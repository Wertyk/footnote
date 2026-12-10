// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IFactRegistry} from "./interfaces/IFactRegistry.sol";

contract FactRegistry is IFactRegistry {
    struct Tags {
        bytes32 revenue;
        bytes32 operatingIncome;
        bool pinned;
    }

    address public immutable override publisher;
    address public immutable override attestor;

    mapping(bytes32 accession => Filing) private _pending;
    mapping(bytes32 accession => uint32) private _confirmedVersion;
    mapping(bytes32 accession => mapping(uint32 version => Filing)) private _filings;
    mapping(uint64 cik => bytes32) private _latestAccession;
    mapping(uint64 cik => Tags) private _tags;

    constructor(address publisher_, address attestor_) {
        if (publisher_ == attestor_) revert SameKey();
        publisher = publisher_;
        attestor = attestor_;
    }

    function propose(Filing calldata filing) external override {
        if (msg.sender != publisher) revert NotPublisher();
        if (
            filing.cik == 0 || filing.accession == bytes32(0) || filing.root == bytes32(0)
                || filing.sourceHash == bytes32(0) || filing.periodEndDay == 0 || filing.filedDay < filing.periodEndDay
                || filing.filedDay > block.timestamp / 1 days || filing.form == 0 || filing.form > 4
        ) revert BadFiling();

        bytes32 accession = filing.accession;
        uint32 confirmedVersion = _confirmedVersion[accession];
        if (confirmedVersion != 0 && _filings[accession][confirmedVersion].cik != filing.cik) revert BadFiling();

        uint32 version = confirmedVersion + 1;
        Filing memory pending = filing;
        pending.version = version;
        _pending[accession] = pending;
        emit FilingProposed(filing.cik, accession, version, pending);
    }

    function confirm(Filing calldata filing) external override {
        if (msg.sender != attestor) revert NotAttestor();
        bytes32 accession = filing.accession;
        Filing memory pending = _pending[accession];
        if (pending.root == bytes32(0)) revert NothingProposed();
        if (
            pending.cik != filing.cik || pending.form != filing.form || pending.periodEndDay != filing.periodEndDay
                || pending.filedDay != filing.filedDay || pending.root != filing.root
                || pending.sourceHash != filing.sourceHash
        ) revert Mismatch();

        delete _pending[accession];
        _filings[accession][pending.version] = pending;
        _confirmedVersion[accession] = pending.version;
        emit FilingConfirmed(pending.cik, accession, pending.version, pending.root);

        if (_movesLatest(pending)) {
            _latestAccession[pending.cik] = accession;
            emit LatestMoved(pending.cik, accession, pending.version);
        }
    }

    function proposeTags(uint64 cik, bytes32 revenueTag, bytes32 operatingIncomeTag) external override {
        if (msg.sender != publisher) revert NotPublisher();
        if (_tags[cik].pinned) revert TagsAlreadyPinned();
        if (cik == 0 || revenueTag == bytes32(0) || operatingIncomeTag == bytes32(0)) revert BadFiling();

        _tags[cik] = Tags(revenueTag, operatingIncomeTag, false);
        emit TagsProposed(cik, revenueTag, operatingIncomeTag);
    }

    function confirmTags(uint64 cik, bytes32 revenueTag, bytes32 operatingIncomeTag) external override {
        if (msg.sender != attestor) revert NotAttestor();
        Tags storage tags = _tags[cik];
        if (tags.pinned) revert TagsAlreadyPinned();
        if (tags.revenue == bytes32(0)) revert NothingProposed();
        if (tags.revenue != revenueTag || tags.operatingIncome != operatingIncomeTag) revert Mismatch();

        tags.pinned = true;
        emit TagsPinned(cik, revenueTag, operatingIncomeTag);
    }

    function pendingOf(bytes32 accession) external view override returns (Filing memory) {
        return _pending[accession];
    }

    function latest(uint64 cik) external view override returns (Filing memory) {
        bytes32 accession = _latestAccession[cik];
        return _filings[accession][_confirmedVersion[accession]];
    }

    function filingAt(bytes32 accession, uint32 version) external view override returns (Filing memory) {
        return _filings[accession][version];
    }

    function tagsOf(uint64 cik) external view override returns (bytes32 revenueTag, bytes32 operatingIncomeTag) {
        Tags storage tags = _tags[cik];
        if (!tags.pinned) return (bytes32(0), bytes32(0));
        return (tags.revenue, tags.operatingIncome);
    }

    function _movesLatest(Filing memory filing) private view returns (bool) {
        bytes32 latestAccession = _latestAccession[filing.cik];
        if (latestAccession == bytes32(0) || latestAccession == filing.accession) return true;

        Filing storage previous = _filings[latestAccession][_confirmedVersion[latestAccession]];
        if (filing.periodEndDay > previous.periodEndDay) return true;
        return filing.periodEndDay == previous.periodEndDay && filing.form >= 3 && filing.filedDay >= previous.filedDay;
    }
}
