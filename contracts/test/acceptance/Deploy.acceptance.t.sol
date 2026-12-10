// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../../script/Deploy.s.sol";
import {PlayerRegistry} from "../../src/PlayerRegistry.sol";

contract DeployTest is Test {
    address internal constant SIGNER_REGISTRY = 0x4f15593fbF7e3491d15080e1610E7AF8deBA1a02;
    Deploy internal deploy;
    Deploy.Config internal c;

    function setUp() public {
        deploy = new Deploy();
        vm.chainId(84532);
        vm.etch(SIGNER_REGISTRY, hex"00");
        c = Deploy.Config(makeAddr("publisher"), makeAddr("attestor"), makeAddr("analyst"), SIGNER_REGISTRY);
    }

    function test_deploysWiredContracts() public {
        Deploy.Deployed memory d = deploy.deployAll(c);
        assertEq(d.registry.publisher(), c.publisher);
        assertEq(d.registry.attestor(), c.attestor);
        assertEq(d.arena.gate(), address(d.gate));
        assertEq(d.arena.registry(), address(d.registry));
        assertEq(d.arena.analyst(), c.analyst);
        assertEq(address(d.players.REGISTRY()), SIGNER_REGISTRY);
    }

    function test_onlyBaseSepolia() public {
        vm.chainId(8453);
        vm.expectRevert(Deploy.WrongChain.selector);
        deploy.deployAll(c);
    }

    /// M1-02: any other contract with code must be refused, not only an address without code.
    function test_onlyOfficialSignerRegistry() public {
        c.signerRegistry = address(this);
        vm.expectRevert(Deploy.WrongSignerRegistry.selector);
        deploy.deployAll(c);
    }

    function test_rolesMustBeDistinctAndSet() public {
        c.analyst = c.publisher;
        vm.expectRevert(Deploy.BadRoles.selector);
        deploy.deployAll(c);
        c.analyst = c.attestor;
        vm.expectRevert(Deploy.BadRoles.selector);
        deploy.deployAll(c);
        c.attestor = c.publisher;
        c.analyst = makeAddr("analyst");
        vm.expectRevert(Deploy.BadRoles.selector);
        deploy.deployAll(c);
        c.attestor = makeAddr("attestor");
        c.analyst = address(0);
        vm.expectRevert(Deploy.BadRoles.selector);
        deploy.deployAll(c);
    }
}
