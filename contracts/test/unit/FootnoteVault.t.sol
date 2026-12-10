// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {B20Constants} from "base-std/lib/B20Constants.sol";
import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {VaultBase} from "../acceptance/Vault.acceptance.t.sol";
import {MockB20} from "../mocks/MockB20.sol";
import {FactRegistry} from "../../src/FactRegistry.sol";
import {FootnoteVault} from "../../src/FootnoteVault.sol";
import {IFactRegistry} from "../../src/interfaces/IFactRegistry.sol";
import {IFootnoteVault} from "../../src/interfaces/IFootnoteVault.sol";
import {IPriceMirror} from "../../src/interfaces/IPriceMirror.sol";
import {IPriceSource} from "../../src/interfaces/IPriceSource.sol";
import {IThesisGate} from "../../src/interfaces/IThesisGate.sol";

contract FootnoteVaultUnitTest is VaultBase {
    function test_listEmitsAndAgentCannotMintOrBurn() public {
        uint64 cik = CIK + 1;
        vm.recordLogs();
        vm.prank(agent);
        address listed = vault.list(cik, "A1");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].emitter, address(vault));
        assertEq(logs[0].topics[0], IFootnoteVault.Listed.selector);
        assertEq(logs[0].topics[1], bytes32(uint256(cik)));
        assertEq(logs[0].topics[2], bytes32(uint256(uint160(listed))));
        assertEq(abi.decode(logs[0].data, (string)), "fpA1");

        vm.startPrank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(MockB20.AccessControlUnauthorizedAccount.selector, agent, B20Constants.MINT_ROLE)
        );
        token.mint(agent, 1);
        vm.expectRevert(
            abi.encodeWithSelector(MockB20.AccessControlUnauthorizedAccount.selector, agent, B20Constants.BURN_ROLE)
        );
        token.burn(1);
        vm.stopPrank();
    }

    function test_openErrorPriorityWithMissingFilingAndStalePrice() public {
        IThesisGate.Evidence memory e;
        uint256 updatedAt = vm.getBlockTimestamp();
        vm.warp(updatedAt + 1 hours + 1);
        vm.expectRevert(IFootnoteVault.NotAgent.selector);
        vault.open(CIK + 1, 0, bytes32(0), 0, e, _who());

        vm.startPrank(agent);
        vm.expectRevert(IFootnoteVault.NotListed.selector);
        vault.open(CIK + 1, 0, bytes32(0), 0, e, _who());
        vm.expectRevert(IFootnoteVault.TooLarge.selector);
        vault.open(CIK, 0, bytes32(0), 0, e, _who());
        vm.expectRevert(abi.encodeWithSelector(IFootnoteVault.StalePrice.selector, updatedAt));
        vault.open(CIK, 1, bytes32(0), 0, e, _who());
        vm.stopPrank();

        _price(2, PRICE, vm.getBlockTimestamp());
        vm.prank(agent);
        vm.expectRevert(_notProven(0, IThesisGate.Reason.NO_FILING));
        vault.open(CIK, 1, bytes32(0), 0, e, _who());
    }

    function test_insufficientCashPrecedesProofAndShareChecks() public {
        IThesisGate.Evidence memory e;
        vm.mockCall(
            address(gate),
            abi.encodeWithSelector(IThesisGate.evaluate.selector),
            abi.encode(uint8(7), IThesisGate.Reason.OK, int256(5000))
        );
        vm.startPrank(agent);
        for (uint64 cik = 1; cik <= 10; ++cik) {
            vault.list(cik, "TEST");
            mirror.setFeed(cik, address(0xFEED));
            mirror.mirror(cik, 1, PRICE, block.timestamp);
            vault.open(cik, NOTIONAL, bytes32(0), 0, e, _who());
        }
        vm.stopPrank();
        vm.clearMockedCalls();
        assertEq(vault.cash(), 0);

        vm.prank(agent);
        vm.expectRevert(IFootnoteVault.NotEnoughCash.selector);
        vault.open(CIK, 1, bytes32(0), 0, e, _who());
    }

    function test_futurePriceRejectedAndBreakChecksEvidenceFirst() public {
        IThesisGate.Evidence memory strong = _q2();
        uint256 future = block.timestamp + 1;
        bytes memory query = abi.encodeCall(IPriceSource.priceOf, (CIK));
        bytes memory stale = abi.encodeWithSelector(IFootnoteVault.StalePrice.selector, future);
        vm.mockCall(address(mirror), query, abi.encode(PRICE, future));
        vm.prank(agent);
        vm.expectRevert(stale);
        vault.open(CIK, NOTIONAL, _acc("0000002488-26-000123"), 1, strong, _who());
        vm.clearMockedCalls();
        uint256 id = _open(strong);
        vm.mockCall(address(mirror), query, abi.encode(PRICE, future));

        vm.expectRevert(IFootnoteVault.NotOpen.selector);
        vault.breakThesis(id + 1, strong);
        vm.expectRevert(IFootnoteVault.SameFiling.selector);
        vault.breakThesis(id, strong);
        IThesisGate.Evidence memory weak = _weak();
        vm.expectRevert(_notBroken(0, IThesisGate.Reason.FACT_NOT_IN_ROOT));
        vault.breakThesis(id, strong);
        vm.expectRevert(stale);
        vault.breakThesis(id, weak);
    }

    function test_reopensWithNewIdAfterCorrectedFilingBreaks() public {
        bytes32 accession = _acc("0000002488-26-000123");
        IThesisGate.Evidence memory strong = _q2();
        uint256 first = _open(strong);
        vm.warp(vm.getBlockTimestamp() + 1 hours + 1);
        vm.prank(agent);
        vm.expectRevert(IFootnoteVault.AlreadyOpen.selector);
        vault.open(CIK, 0, _acc("0000002488-26-000123"), 1, strong, _who());
        _price(2, PRICE, vm.getBlockTimestamp());

        IThesisGate.Evidence memory weak = _file("0000002488-26-000123", Q2, _evidence(Q2, Figures(140, 100, 2, 1)));
        vm.expectEmit(address(vault));
        emit IFootnoteVault.ThesisBroken(
            first, CIK, accession, 2, PRICE, IThesisGate.Reason.BELOW_THRESHOLD, 4000, stranger
        );
        vm.prank(stranger);
        vault.breakThesis(first, weak);

        strong = _q2();
        vm.expectEmit(address(vault));
        emit IFootnoteVault.ThesisOpened(2, CIK, accession, 3, 50e18, PRICE, 5011);
        assertEq(_open(strong), 2);
        assertEq(vault.openPositionOf(CIK), 2);
        assertEq(vault.position(first).closeVersion, 2);
        assertEq(uint8(vault.position(first).status), uint8(IFootnoteVault.Status.CLOSED));
        assertEq(token.totalSupply(), 50e18);
    }

    function test_reopensOnNewQuarterAndCannotCloseWithEvidenceFromItAfterNextFiling() public {
        uint256 first = _open(_q2());
        vault.breakThesis(first, _weak());

        uint32 next = Q3 + 91;
        vm.warp((uint256(next) + 40) * 1 days);
        IThesisGate.Evidence memory strong =
            _file("0000002488-26-000300", next, _evidence(next, Figures(300, 100, 2, 1)));
        _price(2, PRICE, vm.getBlockTimestamp());
        uint256 second = _open(strong);
        assertEq(second, first + 1);

        next += 91;
        vm.warp((uint256(next) + 40) * 1 days);
        IThesisGate.Evidence memory weak = _file("0000002488-26-000400", next, _evidence(next, Figures(110, 100, 2, 1)));
        vm.expectRevert(_notBroken(0, IThesisGate.Reason.FACT_NOT_IN_ROOT));
        vault.breakThesis(second, strong);
        _price(3, PRICE, vm.getBlockTimestamp());
        vault.breakThesis(second, weak);
        assertEq(token.totalSupply(), 0);
    }

    function test_mirrorFeedEventAndRoundStorageBounds() public {
        uint64 cik = CIK + 1;
        vm.prank(agent);
        vm.expectRevert(IPriceMirror.UnknownFeed.selector);
        mirror.mirror(cik, 0, 0, 0);
        vm.expectEmit(address(mirror));
        emit IPriceMirror.FeedSet(cik, address(0xBEEF));
        vm.prank(agent);
        mirror.setFeed(cik, address(0xBEEF));

        uint256 latestTimestamp = type(uint40).max;
        vm.warp(latestTimestamp);
        vm.prank(agent);
        mirror.mirror(cik, type(uint80).max, type(uint96).max, latestTimestamp);
        IPriceMirror.Round memory r = mirror.roundOf(cik);
        assertEq(r.roundId, type(uint80).max);
        assertEq(r.answer, type(uint96).max);
        assertEq(r.updatedAt, latestTimestamp);
        assertEq(r.mirroredAt, latestTimestamp);
        assertEq(mirror.roundOf(CIK).answer, PRICE);

        vm.warp(latestTimestamp + 1);
        vm.prank(agent);
        vm.expectRevert(IPriceMirror.BadRound.selector);
        mirror.mirror(CIK, 2, PRICE, latestTimestamp);
    }

    function test_samePriceRoundTripRoundsDown() public {
        _price(2, 3e8, block.timestamp);
        IThesisGate.Evidence memory strong = _q2();
        vm.prank(agent);
        uint256 id = vault.open(CIK, 10, _acc("0000002488-26-000123"), 1, strong, _who());
        assertEq(vault.position(id).shares, 3);
        assertEq(vault.cash(), vault.INITIAL_CASH() - 9);
        vault.breakThesis(id, _weak());
        assertEq(vault.cash(), vault.INITIAL_CASH());
        assertEq(token.totalSupply(), 0);
    }

    function testFuzz_sharesAndCashAcrossTheMirrorRange(uint96 notionalSeed, uint96 buySeed, uint96 sellSeed) public {
        uint256 notional = bound(notionalSeed, 1, NOTIONAL);
        uint256 buy = bound(buySeed, 1, type(uint96).max);
        uint256 sell = bound(sellSeed, 1, type(uint96).max);
        IThesisGate.Evidence memory strong = _q2();
        _price(2, buy, block.timestamp);
        uint256 shares = notional * 1e8 / buy;
        if (shares * buy / 1e8 == 0) {
            vm.prank(agent);
            vm.expectRevert(IFootnoteVault.ZeroShares.selector);
            vault.open(CIK, notional, _acc("0000002488-26-000123"), 1, strong, _who());
            assertEq(vault.positionCount(), 0);
            return;
        }
        vm.prank(agent);
        uint256 id = vault.open(CIK, notional, _acc("0000002488-26-000123"), 1, strong, _who());
        uint256 debit = shares * buy / 1e8;
        assertEq(vault.position(id).shares, shares);
        assertEq(token.totalSupply(), shares);
        assertEq(vault.cash(), vault.INITIAL_CASH() - debit);

        _price(3, sell, block.timestamp);
        vault.breakThesis(id, _weak());
        assertEq(vault.cash(), vault.INITIAL_CASH() - debit + shares * sell / 1e8);
        assertEq(token.totalSupply(), 0);
    }
}

contract PositionHandler is Test {
    FootnoteVault private immutable _vault;
    FactRegistry private immutable _registry;
    IFactRegistry.Filing private _strongFiling;
    IFactRegistry.Filing private _weakFiling;
    IThesisGate.Evidence private _strongEvidence;
    IThesisGate.Evidence private _weakEvidence;

    constructor(
        FootnoteVault vault,
        IFactRegistry.Filing memory strongFiling,
        IFactRegistry.Filing memory weakFiling,
        IThesisGate.Evidence memory strongEvidence,
        IThesisGate.Evidence memory weakEvidence
    ) {
        _vault = vault;
        _registry = FactRegistry(vault.registry());
        _strongFiling = strongFiling;
        _weakFiling = weakFiling;
        _strongEvidence = strongEvidence;
        _weakEvidence = weakEvidence;
    }

    function rollPosition(uint96 notionalSeed) external {
        uint64 cik = _strongFiling.cik;
        uint256 id = _vault.openPositionOf(cik);
        bool buying = id == 0;
        IFactRegistry.Filing memory filing = buying ? _strongFiling : _weakFiling;
        vm.prank(_registry.publisher());
        _registry.propose(filing);
        vm.prank(_registry.attestor());
        _registry.confirm(filing);
        if (buying) {
            uint256 notional = bound(notionalSeed, 1e18, _vault.MAX_NOTIONAL());
            address agent = _vault.agent();
            uint32 version = _registry.latest(cik).version;
            vm.prank(agent);
            _vault.open(cik, notional, filing.accession, version, _strongEvidence, IFootnoteVault.Provenance(0, 0, 0));
        } else {
            _vault.breakThesis(id, _weakEvidence);
        }
    }
}

contract FootnoteVaultInvariantTest is VaultBase {
    function setUp() public override {
        super.setUp();
        IThesisGate.Evidence memory strong = _q2();
        IFactRegistry.Filing memory strongFiling = registry.latest(CIK);
        IThesisGate.Evidence memory weak = _file("0000002488-26-000123", Q2, _evidence(Q2, Figures(140, 100, 2, 1)));
        PositionHandler handler = new PositionHandler(vault, strongFiling, registry.latest(CIK), strong, weak);
        targetContract(address(handler));
    }

    /// forge-config: default.invariant.depth = 32
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_supplyEqualsSharesOfOpenPositions() public view {
        uint256 sum;
        for (uint256 id = 1; id <= vault.positionCount(); ++id) {
            IFootnoteVault.Position memory p = vault.position(id);
            if (p.status == IFootnoteVault.Status.OPEN) sum += p.shares;
        }
        assertEq(token.totalSupply(), sum);
        assertEq(token.balanceOf(address(vault)), sum);
    }
}
