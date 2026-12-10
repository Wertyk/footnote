// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {StdPrecompiles} from "base-std/StdPrecompiles.sol";
import {B20Constants} from "base-std/lib/B20Constants.sol";
import {Base} from "./Gate.acceptance.t.sol";
import {MockB20, MockB20Factory} from "../mocks/MockB20.sol";
import {FootnoteVault} from "../../src/FootnoteVault.sol";
import {PriceMirror} from "../../src/PriceMirror.sol";
import {ReplayPrice} from "../../src/ReplayPrice.sol";
import {IFactRegistry} from "../../src/interfaces/IFactRegistry.sol";
import {IFootnoteVault} from "../../src/interfaces/IFootnoteVault.sol";
import {IPriceMirror} from "../../src/interfaces/IPriceMirror.sol";
import {IThesisGate} from "../../src/interfaces/IThesisGate.sol";

abstract contract VaultBase is Base {
    uint64 internal constant CIK = 2488;
    uint32 internal constant Q2 = 20_631; // 2026-06-27
    uint32 internal constant Q3 = 20_722; // 2026-09-26
    bytes32 internal constant USD = keccak256("USD");
    bytes32 internal REV = keccak256("us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax");
    bytes32 internal OP = keccak256("us-gaap:OperatingIncomeLoss");
    uint256 internal constant NOTIONAL = 10_000e18;
    uint256 internal constant PRICE = 200e8;

    address internal agent = makeAddr("agent");
    address internal stranger = makeAddr("stranger");
    PriceMirror internal mirror;
    FootnoteVault internal vault;
    MockB20 internal token;

    struct Figures {
        int128 revenue;
        int128 revenueBefore;
        int128 income;
        int128 incomeBefore;
    }

    function setUp() public virtual override {
        super.setUp();
        vm.etch(StdPrecompiles.B20_FACTORY_ADDRESS, address(new MockB20Factory()).code);
        vm.warp(20_789 days + 12 hours);
        mirror = new PriceMirror(agent);
        vault = new FootnoteVault(agent, address(registry), address(gate), address(mirror), false);
        _pin(CIK, REV, OP);
        vm.startPrank(agent);
        mirror.setFeed(CIK, address(0xFEED));
        token = MockB20(vault.list(CIK, "AMD"));
        vm.stopPrank();
        _price(1, PRICE, block.timestamp);
    }

    function _price(uint80 round, uint256 answer, uint256 at) internal {
        vm.prank(agent);
        mirror.mirror(CIK, round, answer, at);
    }

    function _f(bytes32 tag, uint32 start, uint32 end, int128 value) internal pure returns (IThesisGate.Fact memory) {
        return IThesisGate.Fact(tag, USD, start, end, value);
    }

    function _evidence(uint32 end, Figures memory v) internal view returns (IThesisGate.Evidence memory e) {
        e.current = _f(REV, end - 90, end, v.revenue);
        e.prior = _f(REV, end - 454, end - 364, v.revenueBefore);
        e.opCurrent = _f(OP, end - 90, end, v.income);
        e.opPrior = _f(OP, end - 454, end - 364, v.incomeBefore);
    }

    /// @dev Publishes a filing made of exactly these four facts and fills the proofs.
    function _file(string memory accession, uint32 end, IThesisGate.Evidence memory e)
        internal
        returns (IThesisGate.Evidence memory)
    {
        IFactRegistry.Filing memory f;
        f.cik = CIK;
        f.accession = _acc(accession);
        f.form = 1;
        f.periodEndDay = end;
        f.filedDay = end + 39;
        f.sourceHash = keccak256("source");
        bytes32 a = gate.leafOf(CIK, f.accession, e.current);
        bytes32 b = gate.leafOf(CIK, f.accession, e.prior);
        bytes32 c = gate.leafOf(CIK, f.accession, e.opCurrent);
        bytes32 d = gate.leafOf(CIK, f.accession, e.opPrior);
        f.root = _pair(_pair(a, b), _pair(c, d));
        e.currentProof = _proof(b, _pair(c, d));
        e.priorProof = _proof(a, _pair(c, d));
        e.opCurrentProof = _proof(d, _pair(a, b));
        e.opPriorProof = _proof(c, _pair(a, b));
        _publish(f);
        return e;
    }

    function _q2() internal returns (IThesisGate.Evidence memory) {
        return _file("0000002488-26-000123", Q2, _evidence(Q2, Figures(11_536e6, 7_685e6, 1_990e6, -134e6)));
    }

    function _q3(Figures memory v) internal returns (IThesisGate.Evidence memory) {
        return _file("0000002488-26-000191", Q3, _evidence(Q3, v));
    }

    function _weak() internal returns (IThesisGate.Evidence memory) {
        return _q3(Figures(13_377e6, 9_246e6, 2_832e6, 1_270e6));
    }

    function _who() internal pure returns (IFootnoteVault.Provenance memory) {
        return IFootnoteVault.Provenance(keccak256("model"), keccak256("prompt"), keccak256("transcript"));
    }

    function _latest() internal view returns (bytes32) {
        return registry.latest(CIK).accession;
    }

    function _version() internal view returns (uint32) {
        return registry.latest(CIK).version;
    }

    function _open(IThesisGate.Evidence memory e) internal returns (uint256 id) {
        (bytes32 accession, uint32 version) = (_latest(), _version());
        vm.prank(agent);
        id = vault.open(CIK, NOTIONAL, accession, version, e, _who());
    }

    function _notProven(uint8 mask, IThesisGate.Reason reason) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(IFootnoteVault.NotProven.selector, mask, reason);
    }

    function _notBroken(uint8 mask, IThesisGate.Reason reason) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(IFootnoteVault.NotBroken.selector, mask, reason);
    }
}

contract VaultListTest is VaultBase {
    function test_constants() public view {
        assertEq(vault.INITIAL_CASH(), 100_000e18);
        assertEq(vault.MAX_NOTIONAL(), 10_000e18);
        assertEq(vault.MAX_PRICE_AGE(), 1 hours);
        assertEq(vault.MANDATE_BPS(), 5000);
        assertEq(vault.cash(), 100_000e18);
        assertEq(vault.agent(), agent);
        assertEq(vault.registry(), address(registry));
        assertEq(vault.gate(), address(gate));
        assertEq(vault.prices(), address(mirror));
        assertFalse(vault.isReplay());
    }

    function test_tokenBelongsToNobodyButVault() public view {
        assertEq(vault.tokenOf(CIK), address(token));
        assertEq(token.name(), "Footnote Paper AMD");
        assertEq(token.symbol(), "fpAMD");
        assertEq(token.decimals(), 18);
        assertEq(token.extraMetadata("notice"), "Testnet paper position. Not a security. No claim on any stock.");
        assertTrue(token.hasRole(B20Constants.MINT_ROLE, address(vault)));
        assertTrue(token.hasRole(B20Constants.BURN_ROLE, address(vault)));
        assertFalse(token.hasRole(B20Constants.DEFAULT_ADMIN_ROLE, address(vault)));
        assertFalse(token.hasRole(B20Constants.DEFAULT_ADMIN_ROLE, agent));
        assertFalse(token.hasRole(B20Constants.MINT_ROLE, agent));
    }

    function test_onlyAgentListsOnceAndOnlySaneTickers() public {
        vm.prank(stranger);
        vm.expectRevert(IFootnoteVault.NotAgent.selector);
        vault.list(7, "X");
        vm.startPrank(agent);
        vm.expectRevert(IFootnoteVault.AlreadyListed.selector);
        vault.list(CIK, "AMD");
        string[6] memory bad = ["", "TOOLONG", "nvda", "A B", "A\"B", unicode"Ж"];
        for (uint256 i; i < bad.length; i++) {
            vm.expectRevert(IFootnoteVault.BadListing.selector);
            vault.list(7, bad[i]);
        }
        vm.expectRevert(IFootnoteVault.BadListing.selector);
        vault.list(0, "NVDA");
        assertTrue(vault.list(7, "BRK1") != address(0));
        vm.stopPrank();
    }
}

contract VaultOpenTest is VaultBase {
    function test_opensOnProvenMandate() public {
        IThesisGate.Evidence memory e = _q2();
        vm.expectEmit(address(vault));
        emit IFootnoteVault.ThesisOpened(1, CIK, _acc("0000002488-26-000123"), 1, 50e18, PRICE, 5011);
        uint256 id = _open(e);
        assertEq(id, 1);
        assertEq(vault.positionCount(), 1);
        assertEq(vault.openPositionOf(CIK), 1);
        assertEq(vault.cash(), 90_000e18);
        assertEq(token.balanceOf(address(vault)), 50e18);
        assertEq(token.totalSupply(), 50e18);
        IFootnoteVault.Position memory p = vault.position(1);
        assertEq(p.cik, CIK);
        assertEq(uint8(p.status), uint8(IFootnoteVault.Status.OPEN));
        assertEq(p.openedAt, block.timestamp);
        assertEq(p.closedAt, 0);
        assertEq(p.accession, _acc("0000002488-26-000123"));
        assertEq(p.version, 1);
        assertEq(p.shares, 50e18);
        assertEq(p.openPrice, PRICE);
        assertEq(p.openBps, 5011);
        assertEq(p.provenance.modelHash, keccak256("model"));
        assertEq(p.provenance.promptHash, keccak256("prompt"));
        assertEq(p.provenance.transcriptHash, keccak256("transcript"));
    }

    function test_cashPaysForWholeSharesOnly() public {
        _price(2, 333_33333333, block.timestamp);
        _open(_q2());
        uint256 shares = NOTIONAL * 1e8 / 333_33333333;
        assertEq(vault.position(1).shares, shares);
        assertEq(vault.cash(), 100_000e18 - shares * 333_33333333 / 1e8);
    }

    function test_noTradeWithoutL3() public {
        // L3 fails, L2 fails, L1 fails, and no filing at all.
        IThesisGate.Evidence memory none = _evidence(Q2, Figures(2, 1, 2, 1));
        vm.prank(agent);
        vm.expectRevert(_notProven(0, IThesisGate.Reason.NO_FILING));
        vault.open(CIK, NOTIONAL, bytes32(0), 0, none, _who());

        IThesisGate.Evidence memory weak = _weak();
        vm.prank(agent);
        vm.expectRevert(_notProven(3, IThesisGate.Reason.BELOW_THRESHOLD));
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000191"), 1, weak, _who());

        IThesisGate.Evidence memory e = weak;
        e.prior = e.opPrior;
        e.priorProof = e.opPriorProof;
        vm.prank(agent);
        vm.expectRevert(_notProven(1, IThesisGate.Reason.TAG_MISMATCH));
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000191"), 1, e, _who());

        weak = _evidence(Q3, Figures(99_999e6, 9_246e6, 2_832e6, 1_270e6));
        vm.prank(agent);
        vm.expectRevert(_notProven(0, IThesisGate.Reason.FACT_NOT_IN_ROOT));
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000191"), 1, weak, _who());
        assertEq(vault.positionCount(), 0);
        assertEq(token.totalSupply(), 0);
        assertEq(vault.cash(), 100_000e18);
    }

    function test_operatingIncomeProofIsPartOfTheMandate() public {
        IThesisGate.Evidence memory e = _q2();
        e.opCurrentProof = new bytes32[](0);
        vm.prank(agent);
        vm.expectRevert(_notProven(3, IThesisGate.Reason.OPERATING_INCOME_NOT_HIGHER));
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000123"), 1, e, _who());
    }

    function test_staleFilingCannotOpen() public {
        IThesisGate.Evidence memory e = _q2();
        vm.warp((uint256(Q2) + 160) * 1 days + 23 hours);
        _price(2, PRICE, block.timestamp);
        uint256 snapshot = vm.snapshotState();
        _open(e);
        vm.revertToState(snapshot);
        vm.warp((uint256(Q2) + 161) * 1 days);
        _price(3, PRICE, block.timestamp);
        vm.prank(agent);
        vm.expectRevert(_notProven(0, IThesisGate.Reason.STALE_FILING));
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000123"), 1, e, _who());
    }

    function test_stalePriceBlocksTrade() public {
        IThesisGate.Evidence memory e = _q2();
        uint256 at = block.timestamp;
        vm.warp(at + 1 hours);
        uint256 snapshot = vm.snapshotState();
        _open(e);
        vm.revertToState(snapshot);
        vm.warp(at + 1 hours + 1);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(IFootnoteVault.StalePrice.selector, at));
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000123"), 1, e, _who());
    }

    function test_noPriceBlocksTrade() public {
        vm.startPrank(agent);
        vault.list(7, "NVDA");
        IThesisGate.Evidence memory e = _evidence(Q2, Figures(2, 1, 2, 1));
        vm.expectRevert(abi.encodeWithSelector(IFootnoteVault.StalePrice.selector, 0));
        vault.open(7, NOTIONAL, bytes32(0), 0, e, _who());
        vm.stopPrank();
    }

    function test_filingMustBeTheOneAgentChecked() public {
        IThesisGate.Evidence memory e = _q2();
        vm.startPrank(agent);
        vm.expectRevert(IFootnoteVault.StaleFiling.selector);
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000123"), 2, e, _who());
        vm.expectRevert(IFootnoteVault.StaleFiling.selector);
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000191"), 1, e, _who());
        vm.stopPrank();
        _file("0000002488-26-000123", Q2, _evidence(Q2, Figures(11_536e6, 7_685e6, 1_990e6, -134e6)));
        vm.prank(agent);
        vm.expectRevert(IFootnoteVault.StaleFiling.selector);
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000123"), 1, e, _who());
    }

    function test_limits() public {
        IThesisGate.Evidence memory e = _q2();
        vm.prank(stranger);
        vm.expectRevert(IFootnoteVault.NotAgent.selector);
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000123"), 1, e, _who());
        vm.startPrank(agent);
        vm.expectRevert(IFootnoteVault.NotListed.selector);
        vault.open(9, NOTIONAL, _acc("0000002488-26-000123"), 1, e, _who());
        vm.expectRevert(IFootnoteVault.TooLarge.selector);
        vault.open(CIK, NOTIONAL + 1, _acc("0000002488-26-000123"), 1, e, _who());
        vm.expectRevert(IFootnoteVault.TooLarge.selector);
        vault.open(CIK, 0, _acc("0000002488-26-000123"), 1, e, _who());
        vm.expectRevert(IFootnoteVault.ZeroShares.selector);
        vault.open(CIK, 1, _acc("0000002488-26-000123"), 1, e, _who());
        vm.stopPrank();
        _price(2, 0.6e8, block.timestamp);
        vm.startPrank(agent);
        vm.expectRevert(IFootnoteVault.ZeroShares.selector);
        vault.open(CIK, 1, _acc("0000002488-26-000123"), 1, e, _who());
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000123"), 1, e, _who());
        vm.expectRevert(IFootnoteVault.AlreadyOpen.selector);
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000123"), 1, e, _who());
        vm.stopPrank();
    }
}

contract VaultBreakTest is VaultBase {
    uint256 internal id;

    function setUp() public override {
        super.setUp();
        id = _open(_q2());
        vm.warp(block.timestamp + 10 minutes);
    }

    function _refused(IThesisGate.Evidence memory e, uint8 mask, IThesisGate.Reason reason) internal {
        vm.prank(stranger);
        vm.expectRevert(_notBroken(mask, reason));
        vault.breakThesis(id, e);
        assertEq(uint8(vault.position(id).status), uint8(IFootnoteVault.Status.OPEN));
        assertEq(token.balanceOf(address(vault)), 50e18);
    }

    function test_anyoneSellsOnProvenBreak() public {
        IThesisGate.Evidence memory e = _weak();
        _price(2, 240e8, block.timestamp);
        vm.expectEmit(address(vault));
        emit IFootnoteVault.ThesisBroken(
            id, CIK, _acc("0000002488-26-000191"), 1, 240e8, IThesisGate.Reason.BELOW_THRESHOLD, 4467, stranger
        );
        vm.prank(stranger);
        vault.breakThesis(id, e);
        assertEq(vault.cash(), 90_000e18 + 50e18 * 240);
        assertEq(token.totalSupply(), 0);
        assertEq(vault.openPositionOf(CIK), 0);
        IFootnoteVault.Position memory p = vault.position(id);
        assertEq(uint8(p.status), uint8(IFootnoteVault.Status.CLOSED));
        assertEq(p.closedAt, block.timestamp);
        assertEq(p.closePrice, 240e8);
        assertEq(p.closeBps, 4467);
        assertEq(uint8(p.closeReason), uint8(IThesisGate.Reason.BELOW_THRESHOLD));
        assertEq(p.closeAccession, _acc("0000002488-26-000191"));
        assertEq(p.closeVersion, 1);
        assertEq(p.shares, 50e18);
        assertEq(p.accession, _acc("0000002488-26-000123"));
        vm.expectRevert(IFootnoteVault.NotOpen.selector);
        vault.breakThesis(id, e);
    }

    function test_operatingIncomeFellOrStayedIsBreak() public {
        IThesisGate.Evidence memory fell = _q3(Figures(20_000e6, 9_246e6, 1_000e6, 1_270e6));
        vault.breakThesis(id, fell);
        assertEq(uint8(vault.position(id).closeReason), uint8(IThesisGate.Reason.OPERATING_INCOME_NOT_HIGHER));
    }

    function test_operatingIncomeEqualIsBreak() public {
        vault.breakThesis(id, _q3(Figures(20_000e6, 9_246e6, 1_270e6, 1_270e6)));
        assertEq(uint8(vault.position(id).status), uint8(IFootnoteVault.Status.CLOSED));
    }

    function test_thesisThatHoldsCannotBeSold() public {
        _refused(_q3(Figures(20_000e6, 9_246e6, 2_832e6, 1_270e6)), 7, IThesisGate.Reason.OK);
    }

    /// @dev Strong filing, garbage evidence of every kind: never a sale.
    function test_garbageNeverSells() public {
        IThesisGate.Evidence memory good = _q3(Figures(20_000e6, 9_246e6, 2_832e6, 1_270e6));
        IThesisGate.Reason no = IThesisGate.Reason.OPERATING_INCOME_NOT_HIGHER;

        IThesisGate.Evidence memory e = _copy(good);
        e.opCurrentProof = new bytes32[](0);
        _refused(e, 3, no);

        e = _copy(good);
        e.opPriorProof = e.opCurrentProof;
        _refused(e, 3, no);

        e = _copy(good);
        e.opCurrent.value = 1;
        _refused(e, 3, no);

        e = _copy(good);
        e.opPrior.value = 9_999e6;
        _refused(e, 3, no);

        e = _copy(good);
        (e.opCurrent, e.opPrior) = (good.opPrior, good.opCurrent);
        (e.opCurrentProof, e.opPriorProof) = (good.opPriorProof, good.opCurrentProof);
        _refused(e, 3, no);

        e = _copy(good);
        (e.opCurrent, e.opCurrentProof) = (good.opPrior, good.opPriorProof);
        _refused(e, 3, no);

        e = _copy(good);
        (e.opCurrent, e.opCurrentProof) = (good.prior, good.priorProof);
        (e.opPrior, e.opPriorProof) = (good.current, good.currentProof);
        _refused(e, 3, no);

        e = _copy(good);
        e.current.value = 1;
        _refused(e, 0, IThesisGate.Reason.FACT_NOT_IN_ROOT);

        e = _copy(good);
        (e.current, e.currentProof) = (good.prior, good.priorProof);
        _refused(e, 1, IThesisGate.Reason.NOT_CURRENT_PERIOD);

        e = _copy(good);
        (e.prior, e.priorProof) = (good.current, good.currentProof);
        _refused(e, 1, IThesisGate.Reason.BAD_COMPARATIVE);

        e = _copy(good);
        (e.current, e.currentProof) = (good.opCurrent, good.opCurrentProof);
        (e.prior, e.priorProof) = (good.opPrior, good.opPriorProof);
        _refused(e, 3, IThesisGate.Reason.WRONG_METRIC);

        e = _copy(good);
        (e.hasClaim, e.claimedBps) = (true, 10);
        _refused(e, 0, IThesisGate.Reason.CLAIM_MISMATCH);

        IThesisGate.Evidence memory empty;
        _refused(empty, 0, IThesisGate.Reason.FACT_NOT_IN_ROOT);
    }

    /// @dev Operating income of another tag fell, the pinned one rose.
    function test_wrongOperatingTagNeverSells() public {
        IThesisGate.Evidence memory e = _evidence(Q3, Figures(20_000e6, 9_246e6, 1_000e6, 1_270e6));
        e.opCurrent.tag = keccak256("us-gaap:NetIncomeLoss");
        e.opPrior.tag = e.opCurrent.tag;
        _refused(_file("0000002488-26-000191", Q3, e), 3, IThesisGate.Reason.OPERATING_INCOME_NOT_HIGHER);
    }

    function test_operatingIncomeInOtherUnitNeverSells() public {
        IThesisGate.Evidence memory e = _evidence(Q3, Figures(20_000e6, 9_246e6, 1_000e6, 1_270e6));
        e.opCurrent.unit = keccak256("EUR");
        e.opPrior.unit = keccak256("EUR");
        _refused(_file("0000002488-26-000191", Q3, e), 3, IThesisGate.Reason.OPERATING_INCOME_NOT_HIGHER);
    }

    function test_operatingIncomeOfOtherDaysNeverSells() public {
        IThesisGate.Evidence memory e = _evidence(Q3, Figures(20_000e6, 9_246e6, 1_000e6, 1_270e6));
        e.opCurrent.startDay -= 1;
        e = _file("0000002488-26-000191", Q3, e);
        _refused(e, 3, IThesisGate.Reason.OPERATING_INCOME_NOT_HIGHER);
    }

    function test_operatingIncomeOfOtherPriorDaysNeverSells() public {
        IThesisGate.Evidence memory e = _evidence(Q3, Figures(20_000e6, 9_246e6, 1_000e6, 1_270e6));
        e.opPrior.endDay -= 1;
        e = _file("0000002488-26-000191", Q3, e);
        _refused(e, 3, IThesisGate.Reason.OPERATING_INCOME_NOT_HIGHER);
    }

    function test_sameFilingCannotBreakItself() public {
        IThesisGate.Evidence memory e = _evidence(Q2, Figures(11_536e6, 7_685e6, 1_990e6, -134e6));
        vm.expectRevert(IFootnoteVault.SameFiling.selector);
        vault.breakThesis(id, e);
    }

    function test_correctedVersionOfTheSameFilingCanBreak() public {
        IThesisGate.Evidence memory e =
            _file("0000002488-26-000123", Q2, _evidence(Q2, Figures(11_000e6, 7_685e6, 1_990e6, -134e6)));
        vault.breakThesis(id, e);
        assertEq(vault.position(id).closeVersion, 2);
    }

    /// @dev Both keys may correct the dates of the latest filing. An earlier period is not a newer filing.
    function test_earlierPeriodCannotBreak() public {
        vault.breakThesis(id, _weak());
        vm.warp((uint256(Q3) + 91 + 40) * 1 days);
        IThesisGate.Evidence memory e =
            _file("0000002488-26-000300", Q3 + 91, _evidence(Q3 + 91, Figures(30_000e6, 10_000e6, 3_000e6, 1_000e6)));
        _price(9, PRICE, block.timestamp);
        vm.prank(agent);
        uint256 second = vault.open(CIK, NOTIONAL, _acc("0000002488-26-000300"), 1, e, _who());
        e = _file("0000002488-26-000300", Q3 + 60, _evidence(Q3 + 60, Figures(11_000e6, 10_000e6, 3_000e6, 1_000e6)));
        vm.expectRevert(IFootnoteVault.NotNewer.selector);
        vault.breakThesis(second, e);
        e = _file("0000002488-26-000300", Q3 + 91, _evidence(Q3 + 91, Figures(11_000e6, 10_000e6, 3_000e6, 1_000e6)));
        vault.breakThesis(second, e);
        assertEq(vault.position(second).closeVersion, 3);
    }

    function test_olderEvidenceDoesNotWorkAfterNewFiling() public {
        IThesisGate.Evidence memory weak = _weak();
        vm.warp((uint256(Q3) + 91 + 40) * 1 days);
        _file("0000002488-26-000300", Q3 + 91, _evidence(Q3 + 91, Figures(30_000e6, 10_000e6, 3_000e6, 1_000e6)));
        _price(9, PRICE, block.timestamp);
        _refused(weak, 0, IThesisGate.Reason.FACT_NOT_IN_ROOT);
    }

    function test_stalePriceBlocksTheSaleToo() public {
        IThesisGate.Evidence memory e = _weak();
        uint256 at = mirror.roundOf(CIK).updatedAt;
        vm.warp(at + 1 hours + 1);
        vm.expectRevert(abi.encodeWithSelector(IFootnoteVault.StalePrice.selector, at));
        vault.breakThesis(id, e);
        _price(2, PRICE, block.timestamp);
        vault.breakThesis(id, e);
    }

    function test_unknownPosition() public {
        IThesisGate.Evidence memory e = _weak();
        vm.expectRevert(IFootnoteVault.NotOpen.selector);
        vault.breakThesis(0, e);
        vm.expectRevert(IFootnoteVault.NotOpen.selector);
        vault.breakThesis(2, e);
    }

    function test_canOpenAgainAfterBreak() public {
        vault.breakThesis(id, _weak());
        vm.warp((uint256(Q3) + 91 + 40) * 1 days);
        IThesisGate.Evidence memory e =
            _file("0000002488-26-000300", Q3 + 91, _evidence(Q3 + 91, Figures(30_000e6, 10_000e6, 3_000e6, 1_000e6)));
        _price(9, PRICE, block.timestamp);
        vm.prank(agent);
        assertEq(vault.open(CIK, NOTIONAL, _acc("0000002488-26-000300"), 1, e, _who()), 2);
        assertEq(vault.openPositionOf(CIK), 2);
        assertEq(uint8(vault.position(1).status), uint8(IFootnoteVault.Status.CLOSED));
    }

    function testFuzz_cashNeverCreatedOutOfNothing(uint96 openAnswer, uint96 closeAnswer) public {
        uint256 a = bound(openAnswer, 1e6, 1e16);
        uint256 b = bound(closeAnswer, 1e6, 1e16);
        vault.breakThesis(id, _weak());
        uint256 cash = vault.cash();
        vm.warp((uint256(Q3) + 91 + 40) * 1 days);
        IThesisGate.Evidence memory strong =
            _file("0000002488-26-000300", Q3 + 91, _evidence(Q3 + 91, Figures(30_000e6, 10_000e6, 3_000e6, 1_000e6)));
        _price(9, a, block.timestamp);
        vm.prank(agent);
        uint256 second = vault.open(CIK, NOTIONAL, _acc("0000002488-26-000300"), 1, strong, _who());
        uint256 shares = vault.position(second).shares;
        assertEq(vault.cash(), cash - shares * a / 1e8);
        vm.warp((uint256(Q3) + 182 + 40) * 1 days);
        IThesisGate.Evidence memory weak =
            _file("0000002488-26-000400", Q3 + 182, _evidence(Q3 + 182, Figures(11_000e6, 10_000e6, 3_000e6, 1_000e6)));
        _price(10, b, block.timestamp);
        vault.breakThesis(second, weak);
        assertEq(vault.cash(), cash - shares * a / 1e8 + shares * b / 1e8);
        assertEq(token.totalSupply(), 0);
    }

    function _copy(IThesisGate.Evidence memory e) internal pure returns (IThesisGate.Evidence memory) {
        return abi.decode(abi.encode(e), (IThesisGate.Evidence));
    }
}

contract PriceTest is VaultBase {
    function test_keeperCopiesNewerRoundsOnly() public {
        assertEq(mirror.keeper(), agent);
        assertEq(mirror.feedOf(CIK), address(0xFEED));
        IPriceMirror.Round memory r = mirror.roundOf(CIK);
        assertEq(r.roundId, 1);
        assertEq(r.answer, PRICE);
        assertEq(r.updatedAt, block.timestamp);
        assertEq(r.mirroredAt, block.timestamp);
        vm.warp(block.timestamp + 100);
        vm.expectEmit(address(mirror));
        emit IPriceMirror.Mirrored(CIK, 2, 201e8, block.timestamp - 50);
        _price(2, 201e8, block.timestamp - 50);
        (uint256 answer, uint256 at) = mirror.priceOf(CIK);
        assertEq(answer, 201e8);
        assertEq(at, block.timestamp - 50);
        assertEq(mirror.roundOf(CIK).mirroredAt, block.timestamp);
        _price(3, 202e8, block.timestamp - 50);
    }

    function test_badRounds() public {
        vm.startPrank(agent);
        uint256 t = block.timestamp;
        uint256[4][6] memory bad = [
            [uint256(1), 1e8, t, 0],
            [uint256(2), 0, t, 0],
            [uint256(2), 1e8, t + 1, 0],
            [uint256(2), 1e8, t - 1, 0],
            [uint256(2), uint256(type(uint96).max) + 1, t, 0],
            [uint256(2), 1e8, 0, 0]
        ];
        for (uint256 i; i < bad.length; i++) {
            vm.expectRevert(IPriceMirror.BadRound.selector);
            mirror.mirror(CIK, uint80(bad[i][0]), bad[i][1], bad[i][2]);
        }
        vm.expectRevert(IPriceMirror.UnknownFeed.selector);
        mirror.mirror(7, 1, 1e8, t);
        vm.expectRevert(IPriceMirror.FeedAlreadySet.selector);
        mirror.setFeed(CIK, address(0xBEEF));
        vm.expectRevert(IPriceMirror.BadRound.selector);
        mirror.setFeed(0, address(0xBEEF));
        vm.expectRevert(IPriceMirror.BadRound.selector);
        mirror.setFeed(7, address(0));
        vm.stopPrank();
    }

    function test_onlyKeeper() public {
        vm.startPrank(stranger);
        vm.expectRevert(IPriceMirror.NotKeeper.selector);
        mirror.setFeed(7, address(0xBEEF));
        vm.expectRevert(IPriceMirror.NotKeeper.selector);
        mirror.mirror(CIK, 2, 1e8, block.timestamp);
        vm.stopPrank();
    }

    function test_zeroPriceNeverTrades() public {
        ReplayPrice worthless = new ReplayPrice(0);
        FootnoteVault broken = new FootnoteVault(agent, address(registry), address(gate), address(worthless), true);
        IThesisGate.Evidence memory e = _q2();
        vm.startPrank(agent);
        broken.list(CIK, "AMD");
        vm.expectRevert(abi.encodeWithSelector(IFootnoteVault.StalePrice.selector, block.timestamp));
        broken.open(CIK, NOTIONAL, _acc("0000002488-26-000123"), 1, e, _who());
        vm.stopPrank();
    }

    function test_replayPriceIsFixedAndAlwaysFresh() public {
        ReplayPrice fixedPrice = new ReplayPrice(100e8);
        FootnoteVault replay = new FootnoteVault(agent, address(registry), address(gate), address(fixedPrice), true);
        assertTrue(replay.isReplay());
        (uint256 answer, uint256 at) = fixedPrice.priceOf(CIK);
        assertEq(answer, 100e8);
        assertEq(at, block.timestamp);
        IThesisGate.Evidence memory e = _q2();
        vm.startPrank(agent);
        replay.list(CIK, "AMD");
        replay.open(CIK, NOTIONAL, _acc("0000002488-26-000123"), 1, e, _who());
        vm.stopPrank();
        IThesisGate.Evidence memory weak = _weak();
        vm.prank(stranger);
        replay.breakThesis(1, weak);
        assertEq(replay.cash(), 100_000e18);
    }
}
