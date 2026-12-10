// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {StdPrecompiles} from "base-std/StdPrecompiles.sol";

contract SmokeTest is Test {
    function test_toolchain() public pure {
        assertEq(StdPrecompiles.B20_FACTORY_ADDRESS, 0xB20f000000000000000000000000000000000000);
        assertEq(MerkleProof.processProof(new bytes32[](0), bytes32(uint256(1))), bytes32(uint256(1)));
    }
}
