// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {DeployArena} from "../../script/DeployArena.s.sol";
import {FactRegistry} from "../../src/FactRegistry.sol";

/// Replaces only Arena: the registry of facts and the registry of players stay where they are.
contract DeployArenaTest is Test {
    DeployArena internal deploy;
    address internal constant REGISTRY = 0xd8517874d019a4EBE399db5BA1f75f5B210eA9b1;
    address internal constant GATE = 0x3E78fF0D24315Df1f605480BDdBDF0002618fE7C;

    function setUp() public {
        deploy = new DeployArena();
        vm.chainId(84532);
        vm.etch(REGISTRY, address(new FactRegistry(makeAddr("publisher"), makeAddr("attestor"))).code);
        vm.etch(GATE, hex"00");
    }

    function test_wiresTheExistingContracts() public {
        address analyst = makeAddr("analyst");
        uint256 nonce = vm.getNonce(address(deploy));
        address arena = address(deploy.deployArena(analyst));
        assertEq(DeployArenaView(arena).gate(), GATE);
        assertEq(DeployArenaView(arena).registry(), REGISTRY);
        assertEq(DeployArenaView(arena).analyst(), analyst);
        assertEq(vm.getNonce(address(deploy)), nonce + 1); // one contract only
    }

    function test_onlyBaseSepolia() public {
        vm.chainId(8453);
        vm.expectRevert(DeployArena.WrongChain.selector);
        deploy.deployArena(makeAddr("analyst"));
    }

    function test_existingContractsMustBeThere() public {
        vm.etch(GATE, "");
        vm.expectRevert(DeployArena.MissingContract.selector);
        deploy.deployArena(makeAddr("analyst"));
        vm.etch(GATE, hex"00");
        vm.etch(REGISTRY, "");
        vm.expectRevert(DeployArena.MissingContract.selector);
        deploy.deployArena(makeAddr("analyst"));
    }

    function test_analystMustBeSetAndDifferFromTheRegistryKeys() public {
        vm.expectRevert(DeployArena.BadAnalyst.selector);
        deploy.deployArena(address(0));
        address publisher = FactRegistry(REGISTRY).publisher();
        address attestor = FactRegistry(REGISTRY).attestor();
        vm.expectRevert(DeployArena.BadAnalyst.selector);
        deploy.deployArena(publisher);
        vm.expectRevert(DeployArena.BadAnalyst.selector);
        deploy.deployArena(attestor);
    }
}

interface DeployArenaView {
    function gate() external view returns (address);
    function registry() external view returns (address);
    function analyst() external view returns (address);
}
