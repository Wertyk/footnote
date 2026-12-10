// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IThesisGate} from "../interfaces/IThesisGate.sol";

library ThesisRules {
    int256 private constant BPS = 10_000;
    int256 private constant CLAIM_TOLERANCE_BPS = 100;
    uint256 private constant MIN_GROWTH_BPS = 5_000;
    uint256 private constant MAX_AGE_DAYS = 160;
    bytes32 private constant USD = keccak256("USD");

    function isStale(uint32 periodEndDay, uint256 today) internal pure returns (bool) {
        return today > uint256(periodEndDay) + MAX_AGE_DAYS;
    }

    function growthBps(int128 current, int128 prior) internal pure returns (int256) {
        if (prior <= 0) return 0;
        return (int256(current) - int256(prior)) * BPS / int256(prior);
    }

    function claimMatches(int256 claim, int256 actual) internal pure returns (bool) {
        // Growth from int128 values leaves room to add or subtract the tolerance.
        return claim >= actual - CLAIM_TOLERANCE_BPS && claim <= actual + CLAIM_TOLERANCE_BPS;
    }

    function comparability(
        IThesisGate.Fact calldata current,
        IThesisGate.Fact calldata prior,
        uint8 form,
        uint32 periodEndDay
    ) internal pure returns (IThesisGate.Reason) {
        if (current.tag != prior.tag) return IThesisGate.Reason.TAG_MISMATCH;
        if (current.unit != USD || prior.unit != USD) return IThesisGate.Reason.UNIT_NOT_USD;
        if (prior.value <= 0) return IThesisGate.Reason.BASE_NOT_POSITIVE;
        if (current.endDay != periodEndDay) return IThesisGate.Reason.NOT_CURRENT_PERIOD;
        if (current.startDay > current.endDay || prior.startDay > prior.endDay) return IThesisGate.Reason.BAD_DURATION;

        uint256 currentDuration = uint256(current.endDay) - current.startDay + 1;
        uint256 priorDuration = uint256(prior.endDay) - prior.startDay + 1;
        if (!_validDuration(form, currentDuration) || !_validDuration(form, priorDuration)) {
            return IThesisGate.Reason.BAD_DURATION;
        }

        if (prior.endDay > current.endDay) return IThesisGate.Reason.BAD_COMPARATIVE;
        uint256 gap = current.endDay - prior.endDay;
        uint256 durationDifference =
            currentDuration >= priorDuration ? currentDuration - priorDuration : priorDuration - currentDuration;
        if (gap < 357 || gap > 372 || durationDifference > 8) return IThesisGate.Reason.BAD_COMPARATIVE;
        return IThesisGate.Reason.OK;
    }

    function revenueMandate(
        IThesisGate.Evidence calldata evidence,
        bytes32 revenueTag,
        uint256 minGrowthBps,
        int256 actualBps
    ) internal pure returns (IThesisGate.Reason) {
        if (revenueTag == bytes32(0) || evidence.current.tag != revenueTag) {
            return IThesisGate.Reason.WRONG_METRIC;
        }
        if (!_meetsThreshold(evidence.current.value, evidence.prior.value, minGrowthBps, actualBps)) {
            return IThesisGate.Reason.BELOW_THRESHOLD;
        }
        return IThesisGate.Reason.OK;
    }

    function operatingIncomeImproves(IThesisGate.Evidence calldata evidence, bytes32 tag) internal pure returns (bool) {
        return tag != bytes32(0) && _matchesOperatingPeriod(evidence.opCurrent, evidence.current, tag)
            && _matchesOperatingPeriod(evidence.opPrior, evidence.prior, tag)
            && evidence.opCurrent.value > evidence.opPrior.value;
    }

    function _validDuration(uint8 form, uint256 duration) private pure returns (bool) {
        if (form == 1 || form == 3) return duration >= 80 && duration <= 100;
        return (form == 2 || form == 4) && duration >= 350 && duration <= 380;
    }

    function _meetsThreshold(int128 current, int128 prior, uint256 minimum, int256 actual) private pure returns (bool) {
        uint256 threshold = minimum < MIN_GROWTH_BPS ? MIN_GROWTH_BPS : minimum;
        // A threshold no greater than actual growth keeps the product within scaled current.
        if (actual < 0 || threshold > uint256(actual)) return false;
        return int256(current) * BPS >= int256(prior) * (BPS + int256(threshold));
    }

    function _matchesOperatingPeriod(IThesisGate.Fact calldata op, IThesisGate.Fact calldata revenue, bytes32 tag)
        private
        pure
        returns (bool)
    {
        return op.tag == tag && op.unit == USD && op.startDay == revenue.startDay && op.endDay == revenue.endDay;
    }
}
