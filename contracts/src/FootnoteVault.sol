// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {StdPrecompiles} from "base-std/StdPrecompiles.sol";
import {IB20} from "base-std/interfaces/IB20.sol";
import {IB20Factory} from "base-std/interfaces/IB20Factory.sol";
import {B20Constants} from "base-std/lib/B20Constants.sol";
import {B20FactoryLib} from "base-std/lib/B20FactoryLib.sol";
import {IFactRegistry} from "./interfaces/IFactRegistry.sol";
import {IFootnoteVault} from "./interfaces/IFootnoteVault.sol";
import {IPriceSource} from "./interfaces/IPriceSource.sol";
import {IThesisGate} from "./interfaces/IThesisGate.sol";

contract FootnoteVault is IFootnoteVault {
    uint256 public constant override INITIAL_CASH = 100_000e18;
    uint256 public constant override MAX_NOTIONAL = 10_000e18;
    uint256 public constant override MAX_PRICE_AGE = 1 hours;
    uint256 public constant override MANDATE_BPS = 5000;

    uint256 private constant PRICE_SCALE = 1e8;
    bytes32 private constant USD = keccak256("USD");
    // Reserve the CIK during the factory call. B20 addresses have their own prefix.
    address private constant LISTING = address(1);

    address public immutable override agent;
    address public immutable override registry;
    address public immutable override gate;
    address public immutable override prices;
    bool public immutable override isReplay;

    uint256 public override cash = INITIAL_CASH;
    uint256 public override positionCount;
    mapping(uint64 cik => uint256 id) public override openPositionOf;
    mapping(uint64 cik => address token) private _tokens;
    mapping(uint256 id => Position) private _positions;

    constructor(address agent_, address registry_, address gate_, address prices_, bool isReplay_) {
        agent = agent_;
        registry = registry_;
        gate = gate_;
        prices = prices_;
        isReplay = isReplay_;
    }

    modifier onlyAgent() {
        if (msg.sender != agent) revert NotAgent();
        _;
    }

    function list(uint64 cik, string calldata ticker) external override onlyAgent returns (address token) {
        bytes calldata chars = bytes(ticker);
        if (cik == 0 || chars.length == 0 || chars.length > 6) revert BadListing();
        for (uint256 i; i < chars.length; ++i) {
            bytes1 c = chars[i];
            if ((c < "A" || c > "Z") && (c < "0" || c > "9")) revert BadListing();
        }
        if (_tokens[cik] != address(0)) revert AlreadyListed();

        string memory symbol = string.concat("fp", ticker);
        bytes[] memory initCalls = new bytes[](3);
        initCalls[0] = B20FactoryLib.encodeGrantRole(B20Constants.MINT_ROLE, address(this));
        initCalls[1] = B20FactoryLib.encodeGrantRole(B20Constants.BURN_ROLE, address(this));
        initCalls[2] = B20FactoryLib.encodeUpdateExtraMetadata(
            "notice", "Testnet paper position. Not a security. No claim on any stock."
        );
        bytes memory params =
            B20FactoryLib.encodeAssetCreateParams(string.concat("Footnote Paper ", ticker), symbol, address(0), 18);

        _tokens[cik] = LISTING;
        token = StdPrecompiles.B20_FACTORY
            .createB20(IB20Factory.B20Variant.ASSET, bytes32(uint256(cik)), params, initCalls);
        _tokens[cik] = token;
        emit Listed(cik, token, symbol);
    }

    function open(
        uint64 cik,
        uint256 notional,
        bytes32 accession,
        uint32 version,
        IThesisGate.Evidence calldata evidence,
        Provenance calldata provenance
    ) external override onlyAgent returns (uint256 id) {
        address token = tokenOf(cik);
        if (token == address(0)) revert NotListed();
        if (openPositionOf[cik] != 0) revert AlreadyOpen();
        if (notional == 0 || notional > MAX_NOTIONAL) revert TooLarge();
        uint256 price = _freshPrice(cik);
        if (notional > cash) revert NotEnoughCash();
        _requireLatest(cik, accession, version);
        int256 actualBps = _provenGrowth(cik, evidence);
        uint256 shares = notional * PRICE_SCALE / price;
        uint256 cost = shares * price / PRICE_SCALE;
        if (cost == 0) revert ZeroShares();

        id = ++positionCount;
        openPositionOf[cik] = id;
        cash -= cost;
        Position storage p = _positions[id];
        p.cik = cik;
        p.status = Status.OPEN;
        p.openedAt = uint40(block.timestamp);
        p.version = version;
        p.accession = accession;
        p.shares = shares;
        p.openPrice = price;
        p.openBps = actualBps;
        p.provenance = provenance;

        emit ThesisOpened(id, cik, accession, version, shares, price, actualBps);
        IB20(token).mint(address(this), shares);
    }

    function breakThesis(uint256 id, IThesisGate.Evidence calldata evidence) external override {
        Position storage p = _positions[id];
        if (p.status != Status.OPEN) revert NotOpen();
        uint64 cik = p.cik;
        IFactRegistry.Filing memory filing = IFactRegistry(registry).latest(cik);
        if (filing.accession == p.accession && filing.version == p.version) revert SameFiling();
        if (filing.periodEndDay < IFactRegistry(registry).filingAt(p.accession, p.version).periodEndDay) {
            revert NotNewer();
        }
        (uint8 mask, IThesisGate.Reason reason, int256 actualBps) =
            IThesisGate(gate).evaluate(cik, evidence, MANDATE_BPS);
        if (
            mask != 3
                || (reason != IThesisGate.Reason.BELOW_THRESHOLD
                    && (reason != IThesisGate.Reason.OPERATING_INCOME_NOT_HIGHER
                        || !_operatingIncomeNotHigher(filing, evidence)))
        ) revert NotBroken(mask, reason);
        uint256 price = _freshPrice(cik);

        uint256 shares = p.shares;
        cash += Math.mulDiv(shares, price, PRICE_SCALE);
        delete openPositionOf[cik];
        p.status = Status.CLOSED;
        p.closedAt = uint40(block.timestamp);
        p.closeVersion = filing.version;
        p.closeReason = reason;
        p.closeAccession = filing.accession;
        p.closePrice = price;
        p.closeBps = actualBps;

        emit ThesisBroken(id, cik, filing.accession, filing.version, price, reason, actualBps, msg.sender);
        IB20(_tokens[cik]).burn(shares);
    }

    function position(uint256 id) external view override returns (Position memory) {
        return _positions[id];
    }

    function tokenOf(uint64 cik) public view override returns (address token) {
        token = _tokens[cik];
        return token == LISTING ? address(0) : token;
    }

    function _requireLatest(uint64 cik, bytes32 accession, uint32 version) private view {
        IFactRegistry.Filing memory filing = IFactRegistry(registry).latest(cik);
        if (filing.accession != accession || filing.version != version) revert StaleFiling();
    }

    function _provenGrowth(uint64 cik, IThesisGate.Evidence calldata evidence) private view returns (int256 actualBps) {
        uint8 mask;
        IThesisGate.Reason reason;
        (mask, reason, actualBps) = IThesisGate(gate).evaluate(cik, evidence, MANDATE_BPS);
        if (mask != 7) revert NotProven(mask, reason);
    }

    function _freshPrice(uint64 cik) private view returns (uint256 answer) {
        uint256 updatedAt;
        (answer, updatedAt) = IPriceSource(prices).priceOf(cik);
        if (answer == 0 || updatedAt > block.timestamp || block.timestamp - updatedAt > MAX_PRICE_AGE) {
            revert StalePrice(updatedAt);
        }
    }

    function _operatingIncomeNotHigher(IFactRegistry.Filing memory filing, IThesisGate.Evidence calldata evidence)
        private
        view
        returns (bool)
    {
        (, bytes32 tag) = IFactRegistry(registry).tagsOf(filing.cik);
        return tag != bytes32(0) && evidence.opCurrent.value <= evidence.opPrior.value
            && _matchesOperatingPeriod(evidence.opCurrent, evidence.current, tag)
            && _matchesOperatingPeriod(evidence.opPrior, evidence.prior, tag)
            && _inRoot(filing, evidence.opCurrent, evidence.opCurrentProof)
            && _inRoot(filing, evidence.opPrior, evidence.opPriorProof);
    }

    function _matchesOperatingPeriod(IThesisGate.Fact calldata op, IThesisGate.Fact calldata revenue, bytes32 tag)
        private
        pure
        returns (bool)
    {
        return op.tag == tag && op.unit == USD && op.startDay == revenue.startDay && op.endDay == revenue.endDay;
    }

    function _inRoot(IFactRegistry.Filing memory filing, IThesisGate.Fact calldata fact, bytes32[] calldata proof)
        private
        view
        returns (bool)
    {
        bytes32 leaf = IThesisGate(gate).leafOf(filing.cik, filing.accession, fact);
        return MerkleProof.verifyCalldata(proof, filing.root, leaf);
    }
}
