// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IFactRegistry} from "../../src/interfaces/IFactRegistry.sol";
import {IThesisGate} from "../../src/interfaces/IThesisGate.sol";
import {FactRegistry} from "../../src/FactRegistry.sol";
import {ThesisGate} from "../../src/ThesisGate.sol";

abstract contract Base is Test {
    address internal publisher = makeAddr("publisher");
    address internal attestor = makeAddr("attestor");
    FactRegistry internal registry;
    ThesisGate internal gate;
    string internal json;

    function setUp() public virtual {
        registry = new FactRegistry(publisher, attestor);
        gate = new ThesisGate(address(registry));
        json = vm.readFile("../vectors/gate.json");
        vm.warp(20_800 days);
    }

    function _h(string memory s) internal pure returns (bytes32) {
        return keccak256(bytes(s));
    }

    function _acc(string memory s) internal pure returns (bytes32 r) {
        bytes memory b = bytes(s);
        require(b.length == 20, "accession");
        assembly {
            r := mload(add(b, 32))
        }
    }

    function _pair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encode(a, b)) : keccak256(abi.encode(b, a));
    }

    function _fact(string memory path) internal view returns (IThesisGate.Fact memory f) {
        f.tag = _h(vm.parseJsonString(json, string.concat(path, ".tag")));
        f.unit = _h(vm.parseJsonString(json, string.concat(path, ".unit")));
        f.startDay = uint32(vm.parseJsonUint(json, string.concat(path, ".startDay")));
        f.endDay = uint32(vm.parseJsonUint(json, string.concat(path, ".endDay")));
        f.value = int128(vm.parseJsonInt(json, string.concat(path, ".value")));
    }

    function _proof(bytes32 a, bytes32 b) internal pure returns (bytes32[] memory p) {
        p = new bytes32[](2);
        p[0] = a;
        p[1] = b;
    }

    function _publish(IFactRegistry.Filing memory f) internal {
        vm.prank(publisher);
        registry.propose(f);
        vm.prank(attestor);
        registry.confirm(f);
    }

    function _pin(uint64 cik, bytes32 rev, bytes32 op) internal {
        vm.prank(publisher);
        registry.proposeTags(cik, rev, op);
        vm.prank(attestor);
        registry.confirmTags(cik, rev, op);
    }

    function _reasonName(IThesisGate.Reason r) internal pure returns (string memory) {
        string[14] memory n = [
            "OK",
            "NO_FILING",
            "STALE_FILING",
            "FACT_NOT_IN_ROOT",
            "CLAIM_MISMATCH",
            "TAG_MISMATCH",
            "UNIT_NOT_USD",
            "BASE_NOT_POSITIVE",
            "NOT_CURRENT_PERIOD",
            "BAD_DURATION",
            "BAD_COMPARATIVE",
            "WRONG_METRIC",
            "BELOW_THRESHOLD",
            "OPERATING_INCOME_NOT_HIGHER"
        ];
        return n[uint8(r)];
    }

    /// @dev Builds a four-leaf tree from the facts of the case, publishes it and returns ready evidence.
    function _load(string memory p) internal returns (IFactRegistry.Filing memory f, IThesisGate.Evidence memory e) {
        vm.warp(20_800 days);
        f.cik = uint64(vm.parseJsonUint(json, string.concat(p, ".filing.cik")));
        f.accession = _acc(vm.parseJsonString(json, string.concat(p, ".filing.accession")));
        f.form = uint8(vm.parseJsonUint(json, string.concat(p, ".filing.form")));
        f.periodEndDay = uint32(vm.parseJsonUint(json, string.concat(p, ".filing.periodEndDay")));
        f.filedDay = uint32(vm.parseJsonUint(json, string.concat(p, ".filing.filedDay")));
        e.current = _fact(string.concat(p, ".current"));
        e.prior = _fact(string.concat(p, ".prior"));
        e.opCurrent = _fact(string.concat(p, ".opCurrent"));
        e.opPrior = _fact(string.concat(p, ".opPrior"));
        e.hasClaim = vm.parseJsonBool(json, string.concat(p, ".hasClaim"));
        e.claimedBps = vm.parseJsonInt(json, string.concat(p, ".claimedBps"));
        bytes32 a = gate.leafOf(f.cik, f.accession, e.current);
        bytes32 b = gate.leafOf(f.cik, f.accession, e.prior);
        bytes32 c = gate.leafOf(f.cik, f.accession, e.opCurrent);
        bytes32 d = gate.leafOf(f.cik, f.accession, e.opPrior);
        bytes32 ab = _pair(a, b);
        bytes32 cd = _pair(c, d);
        f.root = _pair(ab, cd);
        f.sourceHash = keccak256("source");
        e.currentProof = _proof(b, cd);
        e.priorProof = _proof(a, cd);
        e.opCurrentProof = _proof(d, ab);
        e.opPriorProof = _proof(c, ab);
        _publish(f);
        bytes32 rev = _h(vm.parseJsonString(json, string.concat(p, ".revenueTag")));
        bytes32 op = _h(vm.parseJsonString(json, string.concat(p, ".operatingIncomeTag")));
        _pin(f.cik, rev, op);
        vm.warp(vm.parseJsonUint(json, string.concat(p, ".nowDay")) * 1 days);
    }
}

contract GateVectorsTest is Base {
    function test_allVectors() public {
        uint256 n = vm.parseJsonUint(json, ".count");
        assertGt(n, 20);
        for (uint256 i; i < n; ++i) {
            registry = new FactRegistry(publisher, attestor);
            gate = new ThesisGate(address(registry));
            string memory p = string.concat(".cases[", vm.toString(i), "]");
            string memory name = vm.parseJsonString(json, string.concat(p, ".name"));
            (IFactRegistry.Filing memory f, IThesisGate.Evidence memory e) = _load(p);
            if (vm.parseJsonBool(json, string.concat(p, ".tamperCurrent"))) e.current.value += 1;
            uint256 minBps = vm.parseJsonUint(json, string.concat(p, ".minGrowthBps"));
            (uint8 mask, IThesisGate.Reason reason, int256 bps) = gate.evaluate(f.cik, e, minBps);
            assertEq(mask, vm.parseJsonUint(json, string.concat(p, ".mask")), string.concat(name, " mask"));
            assertEq(_reasonName(reason), vm.parseJsonString(json, string.concat(p, ".reason")), name);
            assertEq(bps, vm.parseJsonInt(json, string.concat(p, ".actualBps")), string.concat(name, " bps"));
        }
    }

    function test_leavesMatchCast() public {
        string memory lj = vm.readFile("../vectors/leaves.json");
        uint256 n = vm.parseJsonUint(lj, ".count");
        assertEq(n, 8);
        for (uint256 i; i < n; ++i) {
            string memory p = string.concat(".leaves[", vm.toString(i), "]");
            json = lj;
            IThesisGate.Fact memory fact = _fact(string.concat(p, ".fact"));
            bytes32 leaf = gate.leafOf(
                uint64(vm.parseJsonUint(lj, string.concat(p, ".cik"))),
                _acc(vm.parseJsonString(lj, string.concat(p, ".accession"))),
                fact
            );
            assertEq(leaf, vm.parseJsonBytes32(lj, string.concat(p, ".leaf")));
        }
    }

    /// Every one of the four facts needs its own proof, not only the current one.
    function test_everyFactNeedsProof() public {
        (IFactRegistry.Filing memory f, IThesisGate.Evidence memory e) = _load(".cases[0]");
        e.prior.value += 1;
        (uint8 mask, IThesisGate.Reason reason,) = gate.evaluate(f.cik, e, 5000);
        assertEq(mask, 0);
        assertEq(_reasonName(reason), "FACT_NOT_IN_ROOT");
        e.prior.value -= 1;
        e.opCurrent.value += 1;
        int256 bps;
        (mask, reason, bps) = gate.evaluate(f.cik, e, 5000);
        assertEq(bps, 10_585); // M1-12
        assertEq(mask, 3);
        assertEq(_reasonName(reason), "OPERATING_INCOME_NOT_HIGHER");
        e.opCurrent.value -= 1;
        e.opPrior.value -= 1;
        (mask, reason,) = gate.evaluate(f.cik, e, 5000);
        assertEq(mask, 3);
        assertEq(_reasonName(reason), "OPERATING_INCOME_NOT_HIGHER");
        e.opPrior.value += 1;
        (mask,,) = gate.evaluate(f.cik, e, 5000);
        assertEq(mask, 7);
    }

    /// M1-01: mask 7 must mean at least +50% even if the caller asks for less.
    function test_mandateFloorCannotBeLowered() public {
        (IFactRegistry.Filing memory f, IThesisGate.Evidence memory e) = _load(".cases[12]");
        uint256[4] memory asked = [uint256(0), 1, 1505, 4999];
        for (uint256 i; i < 4; ++i) {
            (uint8 mask, IThesisGate.Reason reason,) = gate.evaluate(f.cik, e, asked[i]);
            assertEq(mask, 3);
            assertEq(_reasonName(reason), "BELOW_THRESHOLD");
        }
    }

    /// A stricter mandate is honoured: NVIDIA grew 105.85%.
    function test_stricterMandateIsHonoured() public {
        (IFactRegistry.Filing memory f, IThesisGate.Evidence memory e) = _load(".cases[0]");
        (uint8 mask,,) = gate.evaluate(f.cik, e, 10_585);
        assertEq(mask, 7);
        (mask,,) = gate.evaluate(f.cik, e, 10_586);
        assertEq(mask, 3);
    }

    function test_noFiling() public view {
        IThesisGate.Evidence memory e;
        (uint8 mask, IThesisGate.Reason reason,) = gate.evaluate(1, e, 5000);
        assertEq(mask, 0);
        assertEq(uint8(reason), uint8(IThesisGate.Reason.NO_FILING));
    }

    function testFuzz_neverReverts(IThesisGate.Evidence memory e, uint256 minBps, uint32 nowDay) public {
        (IFactRegistry.Filing memory f,) = _load(".cases[0]");
        vm.warp(uint256(nowDay) * 1 days);
        (uint8 mask,,) = gate.evaluate(f.cik, e, minBps);
        assertEq(mask, 0);
    }

    function testFuzz_extremeValuesNeverRevert(int128 cur, int128 prior, int256 claimed, bool hasClaim, uint256 minBps)
        public
    {
        (IFactRegistry.Filing memory f, IThesisGate.Evidence memory e) = _load(".cases[0]");
        e.current.value = cur;
        e.prior.value = prior;
        e.hasClaim = hasClaim;
        e.claimedBps = claimed;
        bytes32 a = gate.leafOf(f.cik, f.accession, e.current);
        bytes32 b = gate.leafOf(f.cik, f.accession, e.prior);
        bytes32 cd = _pair(gate.leafOf(f.cik, f.accession, e.opCurrent), gate.leafOf(f.cik, f.accession, e.opPrior));
        f.root = _pair(_pair(a, b), cd);
        e.currentProof = _proof(b, cd);
        e.priorProof = _proof(a, cd);
        e.opCurrentProof = _proof(gate.leafOf(f.cik, f.accession, e.opPrior), _pair(a, b));
        e.opPriorProof = _proof(gate.leafOf(f.cik, f.accession, e.opCurrent), _pair(a, b));
        _publish(f);
        (uint8 mask, IThesisGate.Reason reason,) = gate.evaluate(f.cik, e, minBps);
        if (prior <= 0) assertEq(uint8(reason), uint8(IThesisGate.Reason.BASE_NOT_POSITIVE));
        if (mask == 7) {
            assertGt(prior, 0);
            assertGe(int256(cur), int256(prior));
        }
    }
}

contract RegistryTest is Base {
    function _f(string memory acc, uint8 form, uint32 period, uint32 filed, bytes32 root)
        internal
        pure
        returns (IFactRegistry.Filing memory f)
    {
        f = IFactRegistry.Filing(1876042, _acc(acc), form, period, filed, 0, root, keccak256("s"));
    }

    function test_rootNeedsTwoKeys() public {
        IFactRegistry.Filing memory f = _f("0001876042-26-000100", 1, 20543, 20584, bytes32(uint256(1)));
        vm.prank(publisher);
        registry.propose(f);
        assertEq(registry.latest(f.cik).root, bytes32(0));
        IFactRegistry.Filing memory g = f;
        vm.prank(publisher);
        vm.expectRevert(IFactRegistry.NotAttestor.selector);
        registry.confirm(g);
        vm.prank(attestor);
        registry.confirm(f);
        assertEq(registry.latest(f.cik).root, f.root);
        assertEq(registry.latest(f.cik).version, 1);
        assertEq(registry.filingAt(f.accession, 1).root, f.root);
    }

    function test_keysMustDiffer() public {
        vm.expectRevert(IFactRegistry.SameKey.selector);
        new FactRegistry(publisher, publisher);
    }

    function test_onlyPublisherProposesAndPins() public {
        IFactRegistry.Filing memory f = _f("0001876042-26-000100", 1, 20543, 20584, bytes32(uint256(1)));
        vm.prank(attestor);
        vm.expectRevert(IFactRegistry.NotPublisher.selector);
        registry.propose(f);
        vm.prank(attestor);
        vm.expectRevert(IFactRegistry.NotPublisher.selector);
        registry.proposeTags(1, bytes32(uint256(1)), bytes32(uint256(2)));
        vm.prank(publisher);
        vm.expectRevert(IFactRegistry.NotAttestor.selector);
        registry.confirmTags(1, bytes32(uint256(1)), bytes32(uint256(2)));
    }

    function test_tagsNeedTwoKeysAndArePinnedOnce() public {
        bytes32 a = bytes32(uint256(1));
        bytes32 b = bytes32(uint256(2));
        vm.prank(attestor);
        vm.expectRevert(IFactRegistry.NothingProposed.selector);
        registry.confirmTags(1, a, b);
        vm.prank(publisher);
        registry.proposeTags(1, a, b);
        (bytes32 rev,) = registry.tagsOf(1);
        assertEq(rev, bytes32(0));
        vm.prank(attestor);
        vm.expectRevert(IFactRegistry.Mismatch.selector);
        registry.confirmTags(1, b, a);
        vm.prank(attestor);
        registry.confirmTags(1, a, b);
        (rev,) = registry.tagsOf(1);
        assertEq(rev, a);
        vm.prank(publisher);
        vm.expectRevert(IFactRegistry.TagsAlreadyPinned.selector);
        registry.proposeTags(1, b, a);
        vm.prank(attestor);
        vm.expectRevert(IFactRegistry.TagsAlreadyPinned.selector);
        registry.confirmTags(1, a, b);
    }

    function test_zeroTagsRejected() public {
        vm.startPrank(publisher);
        vm.expectRevert(IFactRegistry.BadFiling.selector);
        registry.proposeTags(1, bytes32(0), bytes32(uint256(1)));
        vm.expectRevert(IFactRegistry.BadFiling.selector);
        registry.proposeTags(1, bytes32(uint256(1)), bytes32(0));
        vm.expectRevert(IFactRegistry.BadFiling.selector);
        registry.proposeTags(0, bytes32(uint256(1)), bytes32(uint256(1)));
    }

    /// The publisher must not be able to change any field after the attestor computed its own values.
    function test_confirmComparesEveryField() public {
        for (uint256 i; i < 7; ++i) {
            IFactRegistry.Filing memory f = _f("0001876042-26-000100", 1, 20543, 20584, bytes32(uint256(1)));
            vm.prank(publisher);
            registry.propose(f);
            IFactRegistry.Filing memory g = _f("0001876042-26-000100", 1, 20543, 20584, bytes32(uint256(1)));
            if (i == 0) g.cik = 7;
            if (i == 1) g.form = 2;
            if (i == 2) g.periodEndDay += 1;
            if (i == 3) g.filedDay += 1;
            if (i == 4) g.root = bytes32(uint256(2));
            if (i == 5) g.sourceHash = keccak256("t");
            if (i == 6) g.accession = _acc("0001876042-26-000999");
            vm.prank(attestor);
            vm.expectRevert(i == 6 ? IFactRegistry.NothingProposed.selector : IFactRegistry.Mismatch.selector);
            registry.confirm(g);
        }
        assertEq(registry.latest(1876042).root, bytes32(0));
    }

    function test_publisherCannotSwapMetadataBeforeConfirm() public {
        IFactRegistry.Filing memory f = _f("0001876042-26-000100", 1, 20543, 20584, bytes32(uint256(1)));
        vm.startPrank(publisher);
        registry.propose(f);
        IFactRegistry.Filing memory evil = _f("0001876042-26-000100", 2, 20600, 20600, bytes32(uint256(1)));
        registry.propose(evil);
        vm.stopPrank();
        assertEq(registry.pendingOf(f.accession).form, 2);
        vm.prank(attestor);
        vm.expectRevert(IFactRegistry.Mismatch.selector);
        registry.confirm(f);
    }

    /// Circle: Q1 10-Q filed 2026-05-11, then a 10-K/A for 2025 filed 2026-07-13.
    function test_olderAmendmentDoesNotMoveLatest() public {
        IFactRegistry.Filing memory q1 = _f("0001876042-26-000101", 1, 20543, 20584, bytes32(uint256(1)));
        IFactRegistry.Filing memory ka = _f("0001876042-26-000102", 4, 20453, 20647, bytes32(uint256(2)));
        _publish(q1);
        _publish(ka);
        assertEq(registry.latest(q1.cik).accession, q1.accession);
        assertEq(registry.filingAt(ka.accession, 1).root, ka.root);
    }

    function test_samePeriodAmendmentMovesLatest() public {
        IFactRegistry.Filing memory q = _f("0001876042-26-000101", 1, 20543, 20584, bytes32(uint256(1)));
        IFactRegistry.Filing memory qa = _f("0001876042-26-000103", 3, 20543, 20600, bytes32(uint256(3)));
        _publish(q);
        _publish(qa);
        assertEq(registry.latest(q.cik).accession, qa.accession);
    }

    function test_amendmentFiledEarlierDoesNotMoveLatest() public {
        IFactRegistry.Filing memory qa = _f("0001876042-26-000103", 3, 20543, 20600, bytes32(uint256(3)));
        IFactRegistry.Filing memory older = _f("0001876042-26-000105", 3, 20543, 20599, bytes32(uint256(4)));
        _publish(qa);
        _publish(older);
        assertEq(registry.latest(qa.cik).accession, qa.accession);
    }

    function test_samePeriodNonAmendmentDoesNotMoveLatest() public {
        IFactRegistry.Filing memory q = _f("0001876042-26-000101", 1, 20543, 20584, bytes32(uint256(1)));
        IFactRegistry.Filing memory other = _f("0001876042-26-000104", 1, 20543, 20600, bytes32(uint256(3)));
        _publish(q);
        _publish(other);
        assertEq(registry.latest(q.cik).accession, q.accession);
    }

    function test_newVersionIsAppendedAndOldStays() public {
        IFactRegistry.Filing memory f = _f("0001876042-26-000101", 1, 20543, 20584, bytes32(uint256(1)));
        _publish(f);
        f.root = bytes32(uint256(9));
        _publish(f);
        assertEq(registry.latest(f.cik).version, 2);
        assertEq(registry.filingAt(f.accession, 1).root, bytes32(uint256(1)));
        assertEq(registry.filingAt(f.accession, 2).root, bytes32(uint256(9)));
    }

    /// M1-05: a filing cannot be dated in the future.
    function test_futureFilingIsRejected() public {
        IFactRegistry.Filing memory f = _f("0001876042-26-000101", 1, 20790, 20801, bytes32(uint256(1)));
        vm.prank(publisher);
        vm.expectRevert(IFactRegistry.BadFiling.selector);
        registry.propose(f);
        f = _f("0001876042-26-000101", 1, 20790, 20800, bytes32(uint256(1)));
        _publish(f);
        assertEq(registry.latest(f.cik).filedDay, 20800);
    }

    function test_confirmIsSingleUse() public {
        IFactRegistry.Filing memory f = _f("0001876042-26-000101", 1, 20543, 20584, bytes32(uint256(1)));
        _publish(f);
        vm.prank(attestor);
        vm.expectRevert(IFactRegistry.NothingProposed.selector);
        registry.confirm(f);
    }

    function test_badFilingsAreRejected() public {
        IFactRegistry.Filing memory f = _f("0001876042-26-000101", 1, 20543, 20584, bytes32(uint256(1)));
        vm.startPrank(publisher);
        IFactRegistry.Filing memory g = f;
        g.form = 5;
        vm.expectRevert(IFactRegistry.BadFiling.selector);
        registry.propose(g);
        g = _f("0001876042-26-000101", 1, 20543, 20542, bytes32(uint256(1)));
        vm.expectRevert(IFactRegistry.BadFiling.selector);
        registry.propose(g);
        g = _f("0001876042-26-000101", 1, 20543, 20584, bytes32(0));
        vm.expectRevert(IFactRegistry.BadFiling.selector);
        registry.propose(g);
        vm.stopPrank();
        _publish(_f("0001876042-26-000101", 1, 20543, 20584, bytes32(uint256(1))));
        g = _f("0001876042-26-000101", 1, 20543, 20584, bytes32(uint256(1)));
        g.cik = 7;
        vm.prank(publisher);
        vm.expectRevert(IFactRegistry.BadFiling.selector);
        registry.propose(g);
    }
}

/// Real trees built by TypeScript from SEC snapshots, verified by the contract.
contract RealTreesTest is Base {
    function test_realTreesVerify() public {
        string memory tj = vm.readFile("../vectors/trees.json");
        uint256 n = vm.parseJsonUint(tj, ".count");
        assertEq(n, 5);
        for (uint256 i; i < n; ++i) {
            registry = new FactRegistry(publisher, attestor);
            gate = new ThesisGate(address(registry));
            json = tj;
            string memory p = string.concat(".cases[", vm.toString(i), "]");
            (IFactRegistry.Filing memory f, IThesisGate.Evidence memory e) = _load(p);
            f.root = vm.parseJsonBytes32(tj, string.concat(p, ".root"));
            f.sourceHash = vm.parseJsonBytes32(tj, string.concat(p, ".sourceHash"));
            e.currentProof = vm.parseJsonBytes32Array(tj, string.concat(p, ".currentProof"));
            e.priorProof = vm.parseJsonBytes32Array(tj, string.concat(p, ".priorProof"));
            e.opCurrentProof = vm.parseJsonBytes32Array(tj, string.concat(p, ".opCurrentProof"));
            e.opPriorProof = vm.parseJsonBytes32Array(tj, string.concat(p, ".opPriorProof"));
            _publish(f);
            (uint8 mask, IThesisGate.Reason reason,) = gate.evaluate(f.cik, e, 5000);
            assertEq(mask, vm.parseJsonUint(tj, string.concat(p, ".mask")));
            assertEq(_reasonName(reason), vm.parseJsonString(tj, string.concat(p, ".reason")));
            e.current.value += 1;
            (mask,,) = gate.evaluate(f.cik, e, 5000);
            assertEq(mask, 0);
        }
    }
}
