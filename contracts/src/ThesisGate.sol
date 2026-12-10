// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {IFactRegistry} from "./interfaces/IFactRegistry.sol";
import {IThesisGate} from "./interfaces/IThesisGate.sol";
import {ThesisRules} from "./lib/ThesisRules.sol";

contract ThesisGate is IThesisGate {
    IFactRegistry private immutable _registry;

    constructor(address registry) {
        _registry = IFactRegistry(registry);
    }

    function evaluate(uint64 cik, Evidence calldata evidence, uint256 minGrowthBps)
        external
        view
        override
        returns (uint8 mask, Reason reason, int256 actualBps)
    {
        IFactRegistry.Filing memory filing = _registry.latest(cik);
        if (filing.root == bytes32(0)) return (0, Reason.NO_FILING, 0);
        if (ThesisRules.isStale(filing.periodEndDay, block.timestamp / 1 days)) return (0, Reason.STALE_FILING, 0);
        if (
            !_inRoot(filing, evidence.current, evidence.currentProof)
                || !_inRoot(filing, evidence.prior, evidence.priorProof)
        ) {
            return (0, Reason.FACT_NOT_IN_ROOT, 0);
        }

        actualBps = ThesisRules.growthBps(evidence.current.value, evidence.prior.value);
        if (evidence.hasClaim && evidence.prior.value > 0 && !ThesisRules.claimMatches(evidence.claimedBps, actualBps))
        {
            return (0, Reason.CLAIM_MISMATCH, actualBps);
        }

        reason = ThesisRules.comparability(evidence.current, evidence.prior, filing.form, filing.periodEndDay);
        if (reason != Reason.OK) return (1, reason, actualBps);

        (bytes32 revenueTag, bytes32 operatingIncomeTag) = _registry.tagsOf(cik);
        reason = ThesisRules.revenueMandate(evidence, revenueTag, minGrowthBps, actualBps);
        if (reason != Reason.OK) return (3, reason, actualBps);
        if (
            !_inRoot(filing, evidence.opCurrent, evidence.opCurrentProof)
                || !_inRoot(filing, evidence.opPrior, evidence.opPriorProof)
                || !ThesisRules.operatingIncomeImproves(evidence, operatingIncomeTag)
        ) return (3, Reason.OPERATING_INCOME_NOT_HIGHER, actualBps);

        return (7, Reason.OK, actualBps);
    }

    function leafOf(uint64 cik, bytes32 accession, Fact calldata fact) public pure override returns (bytes32) {
        return keccak256(
            bytes.concat(
                keccak256(
                    abi.encode(uint8(1), cik, accession, fact.tag, fact.unit, fact.startDay, fact.endDay, fact.value)
                )
            )
        );
    }

    function _inRoot(IFactRegistry.Filing memory filing, Fact calldata fact, bytes32[] calldata proof)
        private
        pure
        returns (bool)
    {
        return MerkleProof.verifyCalldata(proof, filing.root, leafOf(filing.cik, filing.accession, fact));
    }
}
