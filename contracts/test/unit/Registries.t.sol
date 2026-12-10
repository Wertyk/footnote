// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IFactRegistry} from "../../src/interfaces/IFactRegistry.sol";
import {FactRegistry} from "../../src/FactRegistry.sol";
import {PlayerRegistry} from "../../src/PlayerRegistry.sol";
import {ISignerRegistry} from "../../src/vendor/baseverify/BaseVerifyConsumer.sol";

contract FactRegistryTest is Test {
    address internal constant ATTESTOR = address(1);
    bytes32 internal constant ACCESSION = bytes32("0000000001-26-000001");
    bytes32 internal constant AMENDMENT = bytes32("0000000001-26-000002");
    uint32 internal constant FILED_DAY = 20_020;
    bytes32 internal constant REVENUE = keccak256("us-gaap:Revenues");
    bytes32 internal constant OP_INCOME = keccak256("us-gaap:OperatingIncomeLoss");
    FactRegistry internal registry;

    function setUp() public {
        vm.warp(uint256(FILED_DAY) * 1 days);
        registry = new FactRegistry(address(this), ATTESTOR);
    }

    function test_replacedProposalMustMatchAndVersionsAreAssignedOnConfirmation() public {
        IFactRegistry.Filing memory previous = _filing();
        registry.propose(previous);
        IFactRegistry.Filing memory filing = _filing();
        filing.sourceHash = keccak256("updated source");
        registry.propose(filing);

        vm.expectRevert(IFactRegistry.Mismatch.selector);
        _confirm(previous);
        assertEq(registry.filingAt(filing.accession, 1).root, bytes32(0));
        assertEq(registry.latest(filing.cik).root, bytes32(0));

        _confirm(filing);
        assertEq(registry.latest(filing.cik).version, 1);
        assertEq(registry.filingAt(filing.accession, 1).sourceHash, filing.sourceHash);
        assertEq(registry.filingAt(filing.accession, 2).root, bytes32(0));
    }

    function test_confirmationClearsThePendingFiling() public {
        IFactRegistry.Filing memory filing = _filing();
        IFactRegistry.Filing memory expected = _filing();
        expected.version = 1;

        vm.expectEmit(true, true, false, true, address(registry));
        emit IFactRegistry.FilingProposed(filing.cik, filing.accession, 1, expected);
        registry.propose(filing);
        assertEq(abi.encode(registry.pendingOf(filing.accession)), abi.encode(expected));

        _confirm(filing);
        IFactRegistry.Filing memory empty;
        assertEq(abi.encode(registry.pendingOf(filing.accession)), abi.encode(empty));
        assertEq(abi.encode(registry.filingAt(filing.accession, 1)), abi.encode(expected));

        vm.expectRevert(IFactRegistry.NothingProposed.selector);
        _confirm(filing);
    }

    function test_filingDayChangesAtMidnight() public {
        IFactRegistry.Filing memory filing = _filing();
        uint256 nextDay = (uint256(FILED_DAY) + 1) * 1 days;
        vm.warp(nextDay - 1);
        registry.propose(filing);

        filing.filedDay += 1;
        vm.expectRevert(IFactRegistry.BadFiling.selector);
        registry.propose(filing);
        assertEq(registry.pendingOf(filing.accession).filedDay, FILED_DAY);

        vm.warp(nextDay);
        registry.propose(filing);
        assertEq(registry.pendingOf(filing.accession).filedDay, FILED_DAY + 1);
    }

    function test_confirmTagsChecksCallerThenPinnedStateThenProposal() public {
        vm.expectRevert(IFactRegistry.NotAttestor.selector);
        registry.confirmTags(1, REVENUE, OP_INCOME);

        vm.prank(ATTESTOR);
        vm.expectRevert(IFactRegistry.NothingProposed.selector);
        registry.confirmTags(1, REVENUE, OP_INCOME);

        registry.proposeTags(1, REVENUE, OP_INCOME);
        vm.prank(ATTESTOR);
        vm.expectRevert(IFactRegistry.Mismatch.selector);
        registry.confirmTags(1, OP_INCOME, REVENUE);

        vm.prank(ATTESTOR);
        registry.confirmTags(1, REVENUE, OP_INCOME);

        vm.expectRevert(IFactRegistry.NotAttestor.selector);
        registry.confirmTags(1, OP_INCOME, REVENUE);

        vm.prank(ATTESTOR);
        vm.expectRevert(IFactRegistry.TagsAlreadyPinned.selector);
        registry.confirmTags(1, OP_INCOME, REVENUE);
    }

    function test_replacedTagsMustMatchLatestProposal() public {
        registry.proposeTags(1, REVENUE, OP_INCOME);
        bytes32 newRevenue = keccak256("us-gaap:SalesRevenueNet");
        bytes32 newOpIncome = keccak256("company:OperatingIncome");

        vm.expectEmit(true, false, false, true, address(registry));
        emit IFactRegistry.TagsProposed(1, newRevenue, newOpIncome);
        registry.proposeTags(1, newRevenue, newOpIncome);
        (bytes32 pendingRevenue, bytes32 pendingOpIncome) = registry.tagsOf(1);
        assertEq(pendingRevenue, bytes32(0));
        assertEq(pendingOpIncome, bytes32(0));

        vm.startPrank(ATTESTOR);
        vm.expectRevert(IFactRegistry.Mismatch.selector);
        registry.confirmTags(1, REVENUE, newOpIncome);
        vm.expectRevert(IFactRegistry.Mismatch.selector);
        registry.confirmTags(1, newRevenue, OP_INCOME);
        registry.confirmTags(1, newRevenue, newOpIncome);
        vm.stopPrank();

        (bytes32 revenue, bytes32 operatingIncome) = registry.tagsOf(1);
        assertEq(revenue, newRevenue);
        assertEq(operatingIncome, newOpIncome);
    }

    function test_earlierAmendmentIsStoredAndSameDayAmendmentMovesLatest() public {
        IFactRegistry.Filing memory filing = _filing();
        registry.propose(filing);
        _confirm(filing);

        uint32 filedDay = filing.filedDay;
        filing.accession = AMENDMENT;
        filing.form = 3;
        filing.filedDay = filedDay - 1;
        registry.propose(filing);
        _confirm(filing);
        assertEq(registry.latest(filing.cik).accession, ACCESSION);
        assertEq(registry.filingAt(AMENDMENT, 1).filedDay, filedDay - 1);

        filing.filedDay = filedDay;
        registry.propose(filing);
        _confirm(filing);
        assertEq(registry.latest(filing.cik).accession, AMENDMENT);
        assertEq(registry.latest(filing.cik).version, 2);
    }

    function _filing() internal pure returns (IFactRegistry.Filing memory) {
        return IFactRegistry.Filing(1, ACCESSION, 1, 20_000, FILED_DAY, 77, keccak256("root"), keccak256("source"));
    }

    function _confirm(IFactRegistry.Filing memory filing) internal {
        vm.prank(ATTESTOR);
        registry.confirm(filing);
    }
}

contract PlayerRegistryTest is Test, ISignerRegistry {
    PlayerRegistry internal players;

    event Enrolled(address indexed player, bytes32 indexed identityHash);

    function setUp() public {
        players = new PlayerRegistry(address(this));
    }

    function test_enrollmentEmitsIndexedIdentityAndCountsDistinctWallets() public {
        address first = address(1);
        address second = address(2);
        bytes32 firstIdentity = keccak256("first identity");
        bytes32 secondIdentity = keccak256("second identity");
        uint40 expiration = uint40(block.timestamp + 1 days);

        vm.expectEmit(true, true, false, true, address(players));
        emit Enrolled(first, firstIdentity);
        vm.prank(first);
        players.enroll(firstIdentity, expiration, abi.encode(first, firstIdentity));

        vm.prank(second);
        players.enroll(secondIdentity, expiration, abi.encode(second, secondIdentity));
        assertTrue(players.isVerified(first));
        assertTrue(players.isVerified(second));
        assertEq(players.identityOf(second), secondIdentity);
        assertEq(players.verifiedCount(), 2);
    }

    function verifyVerification(address user, bytes32 identityHash, uint40 expiration, bytes calldata signature)
        external
        view
    {
        assertEq(msg.sender, address(players));
        if (block.timestamp > expiration) revert VerificationExpired(expiration);
        if (keccak256(signature) != keccak256(abi.encode(user, identityHash))) revert InvalidSignature();
    }
}
