// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../../script/Deploy.s.sol";

contract DeployUnitTest is Test {
    address internal constant SIGNER_REGISTRY = 0x4f15593fbF7e3491d15080e1610E7AF8deBA1a02;
    Deploy internal deploy;
    Deploy.Config internal config;

    function setUp() public {
        vm.chainId(84532);
        vm.etch(SIGNER_REGISTRY, hex"00");
        deploy = new Deploy();
        config = Deploy.Config(makeAddr("publisher"), makeAddr("attestor"), makeAddr("analyst"), SIGNER_REGISTRY);
    }

    function test_rejectsOfficialAddressWithoutCode() public {
        vm.etch(SIGNER_REGISTRY, "");
        vm.expectRevert(Deploy.WrongSignerRegistry.selector);
        deploy.deployAll(config);
    }

    function test_rejectsUnsetPublisherOrAttestor() public {
        Deploy.Config memory invalid = config;
        invalid.publisher = address(0);
        vm.expectRevert(Deploy.BadRoles.selector);
        deploy.deployAll(invalid);

        invalid = config;
        invalid.attestor = address(0);
        vm.expectRevert(Deploy.BadRoles.selector);
        deploy.deployAll(invalid);
    }

    function test_rejectsRolesSharingAttestor() public {
        Deploy.Config memory invalid = config;
        invalid.publisher = config.attestor;
        vm.expectRevert(Deploy.BadRoles.selector);
        deploy.deployAll(invalid);

        invalid = config;
        invalid.analyst = config.attestor;
        vm.expectRevert(Deploy.BadRoles.selector);
        deploy.deployAll(invalid);
    }
}
