// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IFactRegistry} from "../../src/interfaces/IFactRegistry.sol";
import {IThesisGate} from "../../src/interfaces/IThesisGate.sol";
import {FactRegistry} from "../../src/FactRegistry.sol";
import {ThesisGate} from "../../src/ThesisGate.sol";

contract ThesisGateTest is Test {
    uint64 internal constant CIK = 1;
    bytes32 internal constant ACCESSION = bytes32("0000000001-26-000001");
    bytes32 internal constant SOURCE = keccak256("filing contents");
    bytes32 internal constant REVENUE = keccak256("us-gaap:Revenues");
    bytes32 internal constant OP_INCOME = keccak256("us-gaap:OperatingIncomeLoss");
    bytes32 internal constant USD = keccak256("USD");
    uint32 internal constant PERIOD_END = 20_000;

    address internal constant ATTESTOR = address(1);
    FactRegistry internal registry;
    ThesisGate internal gate;

    function setUp() public {
        registry = new FactRegistry(address(this), ATTESTOR);
        registry.proposeTags(CIK, REVENUE, OP_INCOME);
        vm.prank(ATTESTOR);
        registry.confirmTags(CIK, REVENUE, OP_INCOME);
        gate = new ThesisGate(address(registry));
        vm.warp(uint256(PERIOD_END) * 1 days);
    }

    function testFuzz_quarterDuration(uint8 daysSeed, bool amendment) public {
        uint32 duration = uint32(bound(daysSeed, 79, 101));
        uint8 form = amendment ? 3 : 1;
        IThesisGate.Evidence memory e = _evidence(PERIOD_END, 365, duration, duration);
        if (duration >= 80 && duration <= 100) {
            _check(form, e, 5_000, 7, IThesisGate.Reason.OK, 5_000);
        } else {
            _check(form, e, 5_000, 1, IThesisGate.Reason.BAD_DURATION, 5_000);
        }
    }

    function testFuzz_annualDuration(uint16 daysSeed, bool amendment) public {
        uint32 duration = uint32(bound(daysSeed, 349, 381));
        uint8 form = amendment ? 4 : 2;
        IThesisGate.Evidence memory e = _evidence(PERIOD_END, 365, duration, duration);
        if (duration >= 350 && duration <= 380) {
            _check(form, e, 5_000, 7, IThesisGate.Reason.OK, 5_000);
        } else {
            _check(form, e, 5_000, 1, IThesisGate.Reason.BAD_DURATION, 5_000);
        }
    }

    function testFuzz_comparativeEndGap(uint16 daysSeed) public {
        uint32 gap = uint32(bound(daysSeed, 356, 373));
        IThesisGate.Evidence memory e = _evidence(PERIOD_END, gap, 91, 91);
        if (gap >= 357 && gap <= 372) {
            _check(1, e, 5_000, 7, IThesisGate.Reason.OK, 5_000);
        } else {
            _check(1, e, 5_000, 1, IThesisGate.Reason.BAD_COMPARATIVE, 5_000);
        }
    }

    function testFuzz_comparativeDurationDifference(uint8 daysSeed, bool currentIsLonger) public {
        uint32 longer = 90 + uint32(bound(daysSeed, 6, 10));
        IThesisGate.Evidence memory e =
            _evidence(PERIOD_END, 365, currentIsLonger ? longer : 90, currentIsLonger ? 90 : longer);
        if (longer <= 98) {
            _check(1, e, 5_000, 7, IThesisGate.Reason.OK, 5_000);
        } else {
            _check(1, e, 5_000, 1, IThesisGate.Reason.BAD_COMPARATIVE, 5_000);
        }
    }

    function testFuzz_claimTolerance(int16 offsetSeed) public {
        int256 offset = bound(int256(offsetSeed), -102, 102);
        IThesisGate.Evidence memory e = _evidence(PERIOD_END, 365, 91, 91);
        e.hasClaim = true;
        e.claimedBps = 5_000 + offset;
        if (offset >= -100 && offset <= 100) {
            _check(1, e, 5_000, 7, IThesisGate.Reason.OK, 5_000);
        } else {
            _check(1, e, 5_000, 0, IThesisGate.Reason.CLAIM_MISMATCH, 5_000);
        }
    }

    function testFuzz_freshnessAtEndOfDay(uint8 ageSeed, uint32 periodEndSeed) public {
        uint256 age = bound(ageSeed, 159, 161);
        uint32 periodEnd = uint32(bound(periodEndSeed, 500, type(uint32).max));
        vm.warp((uint256(periodEnd) + age + 1) * 1 days - 1);
        IThesisGate.Evidence memory e = _evidence(periodEnd, 365, 91, 91);
        if (age <= 160) {
            _check(1, e, 5_000, 7, IThesisGate.Reason.OK, 5_000);
        } else {
            _check(1, e, 5_000, 0, IThesisGate.Reason.STALE_FILING, 0);
        }
    }

    function test_reversedPeriodsAndFutureComparative() public {
        IThesisGate.Evidence memory e = _evidence(PERIOD_END, 365, 91, 91);
        e.current.startDay = e.current.endDay + 1;
        _check(1, e, 5_000, 1, IThesisGate.Reason.BAD_DURATION, 5_000);

        e = _evidence(PERIOD_END, 365, 91, 91);
        e.prior.startDay = e.prior.endDay + 1;
        _check(1, e, 5_000, 1, IThesisGate.Reason.BAD_DURATION, 5_000);

        e.prior.startDay = PERIOD_END - 89;
        e.prior.endDay = PERIOD_END + 1;
        _check(1, e, 5_000, 1, IThesisGate.Reason.BAD_COMPARATIVE, 5_000);
    }

    function test_extremeValuesAndThresholds() public {
        IThesisGate.Evidence memory e = _evidence(PERIOD_END, 365, 91, 91);
        e.current.value = type(int128).min;
        e.prior.value = type(int128).max;
        e.hasClaim = true;
        e.claimedBps = type(int256).max;
        _check(1, e, type(uint256).max, 0, IThesisGate.Reason.CLAIM_MISMATCH, -20_000);

        e.current.value = type(int128).max;
        e.prior.value = 1;
        int256 growth = (int256(type(int128).max) - 1) * 10_000;
        e.claimedBps = type(int256).min;
        _check(1, e, 0, 0, IThesisGate.Reason.CLAIM_MISMATCH, growth);

        e.hasClaim = false;
        _check(1, e, uint256(growth), 7, IThesisGate.Reason.OK, growth);
        _check(1, e, uint256(growth) + 1, 3, IThesisGate.Reason.BELOW_THRESHOLD, growth);
        _check(1, e, type(uint256).max, 3, IThesisGate.Reason.BELOW_THRESHOLD, growth);

        e.prior.value = type(int128).min;
        _check(1, e, type(uint256).max, 1, IThesisGate.Reason.BASE_NOT_POSITIVE, 0);
    }

    function test_revenueGrowthHasFiftyPercentFloor() public {
        IThesisGate.Evidence memory e = _evidence(PERIOD_END, 365, 91, 91);
        e.prior.value = 10_000;
        e.current.value = 14_999;
        _publish(1, e, 2);
        _assertVerdict(e, 0, 3, IThesisGate.Reason.BELOW_THRESHOLD, 4_999);
        _assertVerdict(e, 4_999, 3, IThesisGate.Reason.BELOW_THRESHOLD, 4_999);

        e.current.value = 15_000;
        _publish(1, e, 2);
        _assertVerdict(e, 0, 7, IThesisGate.Reason.OK, 5_000);
        _assertVerdict(e, 5_000, 7, IThesisGate.Reason.OK, 5_000);
        _assertVerdict(e, 5_001, 3, IThesisGate.Reason.BELOW_THRESHOLD, 5_000);
    }

    function test_smallDeclineReportsGrowthRoundedToZero() public {
        IThesisGate.Evidence memory e = _evidence(PERIOD_END, 365, 91, 91);
        e.current.value = 99_999;
        e.prior.value = 100_000;
        _check(1, e, 0, 3, IThesisGate.Reason.BELOW_THRESHOLD, 0);
    }

    function test_longProofAndBadOperatingProof() public {
        IThesisGate.Evidence memory e = _evidence(PERIOD_END, 365, 91, 91);
        _publish(1, e, 512);
        _assertVerdict(e, 5_000, 7, IThesisGate.Reason.OK, 5_000);

        e.opPriorProof[511] = bytes32(0);
        _assertVerdict(e, 5_001, 3, IThesisGate.Reason.BELOW_THRESHOLD, 5_000);
        _assertVerdict(e, 5_000, 3, IThesisGate.Reason.OPERATING_INCOME_NOT_HIGHER, 5_000);

        e.priorProof[511] = bytes32(0);
        _assertVerdict(e, 5_000, 0, IThesisGate.Reason.FACT_NOT_IN_ROOT, 0);
    }

    function _evidence(uint32 periodEnd, uint32 gap, uint32 duration, uint32 priorDuration)
        internal
        pure
        returns (IThesisGate.Evidence memory e)
    {
        uint32 priorEnd = periodEnd - gap;
        e.current = IThesisGate.Fact(REVENUE, USD, periodEnd - duration + 1, periodEnd, 150);
        e.prior = IThesisGate.Fact(REVENUE, USD, priorEnd - priorDuration + 1, priorEnd, 100);
        e.opCurrent = IThesisGate.Fact(OP_INCOME, USD, e.current.startDay, periodEnd, -5);
        e.opPrior = IThesisGate.Fact(OP_INCOME, USD, e.prior.startDay, priorEnd, -10);
    }

    function _check(
        uint8 form,
        IThesisGate.Evidence memory e,
        uint256 threshold,
        uint8 mask,
        IThesisGate.Reason reason,
        int256 bps
    ) internal {
        _publish(form, e, 2);
        _assertVerdict(e, threshold, mask, reason, bps);
    }

    function _assertVerdict(
        IThesisGate.Evidence memory e,
        uint256 threshold,
        uint8 expectedMask,
        IThesisGate.Reason expectedReason,
        int256 expectedBps
    ) internal view {
        (uint8 mask, IThesisGate.Reason reason, int256 bps) = gate.evaluate(CIK, e, threshold);
        assertEq(mask, expectedMask, "mask");
        assertEq(uint8(reason), uint8(expectedReason), "reason");
        assertEq(bps, expectedBps, "growth");
    }

    function _publish(uint8 form, IThesisGate.Evidence memory e, uint256 proofLength) internal {
        bytes32 current = _leaf(e.current);
        bytes32 prior = _leaf(e.prior);
        bytes32 opCurrent = _leaf(e.opCurrent);
        bytes32 opPrior = _leaf(e.opPrior);
        bytes32 revenue = _pair(current, prior);
        bytes32 operatingIncome = _pair(opCurrent, opPrior);
        bytes32 root = _pair(revenue, operatingIncome);
        e.currentProof = new bytes32[](proofLength);
        e.priorProof = new bytes32[](proofLength);
        e.opCurrentProof = new bytes32[](proofLength);
        e.opPriorProof = new bytes32[](proofLength);
        e.currentProof[0] = prior;
        e.priorProof[0] = current;
        e.opCurrentProof[0] = opPrior;
        e.opPriorProof[0] = opCurrent;
        e.currentProof[1] = operatingIncome;
        e.priorProof[1] = operatingIncome;
        e.opCurrentProof[1] = revenue;
        e.opPriorProof[1] = revenue;
        for (uint256 i = 2; i < proofLength; ++i) {
            bytes32 sibling = bytes32(i);
            e.currentProof[i] = sibling;
            e.priorProof[i] = sibling;
            e.opCurrentProof[i] = sibling;
            e.opPriorProof[i] = sibling;
            root = _pair(root, sibling);
        }
        IFactRegistry.Filing memory filing =
            IFactRegistry.Filing(CIK, ACCESSION, form, e.current.endDay, e.current.endDay, 0, root, SOURCE);
        registry.propose(filing);
        vm.prank(ATTESTOR);
        registry.confirm(filing);
    }

    function _leaf(IThesisGate.Fact memory f) internal pure returns (bytes32) {
        return keccak256(
            bytes.concat(keccak256(abi.encode(uint8(1), CIK, ACCESSION, f.tag, f.unit, f.startDay, f.endDay, f.value)))
        );
    }

    function _pair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encode(a, b)) : keccak256(abi.encode(b, a));
    }
}
