// SPDX-License-Identifier: MPL-2.0
pragma solidity 0.8.24;

/// @dev For tests that are not about the total sell budget.
function unlimitedBudgets(uint256 count) pure returns (uint256[] memory budgets) {
    budgets = new uint256[](count);
    for (uint256 i = 0; i < count; i++) {
        budgets[i] = type(uint256).max;
    }
}
