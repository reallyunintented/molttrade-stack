// SPDX-License-Identifier: MPL-2.0
pragma solidity 0.8.24;

import "forge-std/Test.sol";
import "../src/BilateralSettlement.sol";
import "../src/PolicyRegistry.sol";
import "../src/types/MoltTradeTypes.sol";
import "./mocks/MockERC20.sol";

/// @notice What a stolen agent key can do inside a policy with a per-trade cap.
/// The victim never signs anything after setting the policy.
contract RepeatedTradeDrainTest is Test {
    uint256 constant CAP = 100e18;
    uint256 constant BUDGET = 500e18;
    uint256 constant BALANCE = 10_000e18;

    BilateralSettlement settlement;
    PolicyRegistry registry;
    MockERC20 usd;
    MockERC20 coin;

    uint256 stolenAgentKey = 0xA1;
    uint256 thiefAgentKey = 0xB1;
    address victim = makeAddr("victim");
    address thief = makeAddr("thief");
    address friend = makeAddr("friend");

    function setUp() public {
        registry = new PolicyRegistry();
        settlement = new BilateralSettlement(address(registry));
        usd = new MockERC20("USD", "USD", 18);
        coin = new MockERC20("COIN", "COIN", 18);

        usd.mint(victim, BALANCE);
        coin.mint(thief, 1000); // 1000 wei: worth nothing
        vm.prank(victim);
        usd.approve(address(settlement), type(uint256).max);
        vm.prank(thief);
        coin.approve(address(settlement), type(uint256).max);

        _policy(victim, vm.addr(stolenAgentKey), usd, coin, CAP, BUDGET, new address[](0));
        _policy(thief, vm.addr(thiefAgentKey), coin, usd, 0, type(uint256).max, new address[](0));
    }

    /// Before the budget existed this loop emptied the wallet in one block.
    function test_budgetStopsRepeatedTrades() public {
        for (uint256 i = 0; i < BUDGET / CAP; i++) {
            _trade(CAP, 1);
        }
        assertEq(settlement.remainingSellBudget(victim, address(usd)), 0);

        _expectBudgetFailure(CAP, 0);
        _expectBudgetFailure(1, 0);
        assertEq(usd.balanceOf(thief), BUDGET, "loss is capped at the budget");
        assertEq(usd.balanceOf(victim), BALANCE - BUDGET);
    }

    function test_partialBudgetAllowsOnlyTheRemainder() public {
        for (uint256 i = 0; i < BUDGET / CAP - 1; i++) {
            _trade(CAP, 1);
        }
        _trade(CAP - 1e18, 1);
        assertEq(settlement.remainingSellBudget(victim, address(usd)), 1e18);
        _expectBudgetFailure(1e18 + 1, 1e18);
        _trade(1e18, 1);
    }

    function test_waitingAndPausingDoNotRefillTheBudget() public {
        _spendBudget();
        vm.warp(block.timestamp + 365 days);
        _expectBudgetFailure(1, 0);
        vm.startPrank(victim);
        registry.pausePolicy();
        registry.unpausePolicy();
        settlement.cancelNonce();
        vm.stopPrank();
        _expectBudgetFailure(1, 0);
    }

    function test_newPolicyRefillsTheBudget() public {
        _spendBudget();
        _policy(victim, vm.addr(stolenAgentKey), usd, coin, CAP, BUDGET, new address[](0));
        assertEq(settlement.remainingSellBudget(victim, address(usd)), BUDGET);
        _trade(CAP, 1);
        assertEq(settlement.remainingSellBudget(victim, address(usd)), BUDGET - CAP);
    }

    function test_failedTradeDoesNotUseBudget() public {
        vm.prank(victim);
        usd.approve(address(settlement), 0);
        (SettlementIntent memory a, bytes memory sa, SettlementIntent memory b, bytes memory sb) =
            _signed(CAP, 1);
        vm.expectRevert();
        settlement.settle(a, sa, b, sb);
        assertEq(settlement.remainingSellBudget(victim, address(usd)), BUDGET);
    }

    function test_budgetCountsTheFeeToo() public {
        settlement.setFee(100, friend);
        _trade(CAP, 1);
        assertEq(usd.balanceOf(friend), CAP / 100);
        assertEq(settlement.remainingSellBudget(victim, address(usd)), BUDGET - CAP);
        assertEq(usd.balanceOf(victim), BALANCE - CAP);
    }

    /// The thief is side B here, so both sides of a trade are covered.
    function test_budgetAppliesToSideB() public {
        _spendBudget();
        (SettlementIntent memory a, bytes memory sa, SettlementIntent memory b, bytes memory sb) =
            _signed(1, 1);
        vm.expectRevert(_budgetError(1, 0));
        settlement.settle(b, sb, a, sa);
    }

    /// Whatever the trade sizes, the victim never loses more than the budget.
    function testFuzz_lossNeverExceedsBudget(uint256[12] memory amounts) public {
        for (uint256 i = 0; i < amounts.length; i++) {
            (
                SettlementIntent memory a,
                bytes memory sa,
                SettlementIntent memory b,
                bytes memory sb
            ) = _signed(bound(amounts[i], 1, CAP), 1);
            try settlement.settle(a, sa, b, sb) { } catch { }
            uint256 lost = BALANCE - usd.balanceOf(victim);
            assertLe(lost, BUDGET);
            assertEq(settlement.remainingSellBudget(victim, address(usd)), BUDGET - lost);
        }
    }

    /// Control: one trade above the cap is refused.
    function test_singleTradeAboveCapIsRefused() public {
        _expectPolicyFailure(CAP + 1);
    }

    /// Control: a counterparty allowlist does stop this thief.
    function test_counterpartyAllowlistStopsThief() public {
        address[] memory allowed = new address[](1);
        allowed[0] = friend;
        _policy(victim, vm.addr(stolenAgentKey), usd, coin, CAP, BUDGET, allowed);
        _expectPolicyFailure(CAP);
    }

    function _expectPolicyFailure(uint256 amount) internal {
        (SettlementIntent memory a, bytes memory sa, SettlementIntent memory b, bytes memory sb) =
            _signed(amount, 1);
        vm.expectRevert(
            abi.encodeWithSelector(BilateralSettlement.PolicyCheckFailed.selector, victim)
        );
        settlement.settle(a, sa, b, sb);
    }

    function _expectBudgetFailure(uint256 amount, uint256 remaining) internal {
        (SettlementIntent memory a, bytes memory sa, SettlementIntent memory b, bytes memory sb) =
            _signed(amount, 1);
        vm.expectRevert(_budgetError(amount, remaining));
        settlement.settle(a, sa, b, sb);
    }

    function _budgetError(uint256 amount, uint256 remaining) internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            BilateralSettlement.SellBudgetExceeded.selector, victim, address(usd), amount, remaining
        );
    }

    function _spendBudget() internal {
        for (uint256 i = 0; i < BUDGET / CAP; i++) {
            _trade(CAP, 1);
        }
    }

    function _trade(uint256 pays, uint256 gets) internal {
        (SettlementIntent memory a, bytes memory sa, SettlementIntent memory b, bytes memory sb) =
            _signed(pays, gets);
        settlement.settle(a, sa, b, sb);
    }

    function _signed(uint256 pays, uint256 gets)
        internal
        view
        returns (
            SettlementIntent memory a,
            bytes memory sa,
            SettlementIntent memory b,
            bytes memory sb
        )
    {
        a = _intent(victim, thief, usd, pays, coin, gets);
        uint256 fee = pays * settlement.feeBps() / 10_000;
        b = _intent(thief, victim, coin, gets, usd, pays - fee);
        sa = _sign(a, stolenAgentKey);
        sb = _sign(b, thiefAgentKey);
    }

    function _intent(
        address owner,
        address counterparty,
        MockERC20 sell,
        uint256 sellAmount,
        MockERC20 buy,
        uint256 minBuy
    ) internal view returns (SettlementIntent memory) {
        return SettlementIntent({
            owner: owner,
            sellToken: address(sell),
            sellAmount: sellAmount,
            buyToken: address(buy),
            minBuyAmount: minBuy,
            counterparty: counterparty,
            nonce: settlement.nonces(owner),
            deadline: block.timestamp + 1 hours,
            policyNonce: registry.policyNonce(owner),
            maxFeeBps: settlement.feeBps()
        });
    }

    function _sign(SettlementIntent memory intent, uint256 key)
        internal
        view
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, settlement.intentDigest(intent));
        return abi.encodePacked(r, s, v);
    }

    function _policy(
        address owner,
        address agent,
        MockERC20 sell,
        MockERC20 buy,
        uint256 cap,
        uint256 budget,
        address[] memory counterparties
    ) internal {
        address[] memory sells = new address[](1);
        address[] memory buys = new address[](1);
        uint256[] memory caps = new uint256[](1);
        uint256[] memory budgets = new uint256[](1);
        budgets[0] = budget;
        (sells[0], buys[0], caps[0]) = (address(sell), address(buy), cap);
        vm.prank(owner);
        registry.setPolicy(
            PolicyConfig({ agent: agent, validUntil: 0 }),
            PolicyAddresses({
                allowedSellTokens: sells,
                maxSellAmountsPerToken: caps,
                totalSellBudgetsPerToken: budgets,
                allowedBuyTokens: buys,
                allowedCounterparties: counterparties
            })
        );
    }
}
