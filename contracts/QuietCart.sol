// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @notice Minimal ERC-7984 surface QuietCart needs. Amounts are euint64
/// handles (bytes32 under the hood), matching cUSDCMock on BSC testnet.
interface IERC7984 {
    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred);
    function confidentialTransferFrom(address from, address to, euint64 amount)
        external
        returns (euint64 transferred);
    function confidentialBalanceOf(address account) external view returns (euint64);
}

/// @title QuietCart
/// @notice Confidential group bulk buying for small warungs, farmers and shops.
/// Members are often direct competitors, so each member's quantity, maximum
/// budget and deposit stay FHE-encrypted end to end. The contract aggregates
/// encrypted quantities, selects a public bulk tier price homomorphically,
/// checks every member's encrypted payable against their encrypted budget and
/// actual escrowed deposit, and publicly decrypts exactly one bit: whether
/// the all-or-nothing round succeeded. On success the supplier learns only
/// the aggregate quantity to fulfil; individual quantities and budgets are
/// never revealed. On failure every member pulls a full refund.
///
/// Tiers (aggregate units -> unit price, cUSDC base units, 6 decimals):
///   >= 200 units: price1, >= 500 units: price2, >= 1000 units: price3.
/// Prices are public by design; quantities, budgets and deposits are not.
contract QuietCart is ZamaBscConfig {
    enum State {
        Open,
        Closed,
        Finalized
    }

    uint64 public constant TIER1_QTY = 200;
    uint64 public constant TIER2_QTY = 500;
    uint64 public constant TIER3_QTY = 1000;
    uint256 public constant MAX_MEMBERS = 10;
    /// @dev Bounds qty so qty * price can never wrap euint64:
    /// 10_000 * MAX_UNIT_PRICE (10 cUSDC) = 1e11, far below 2^64.
    uint64 public constant MAX_QTY_PER_MEMBER = 10_000;
    uint64 public constant MAX_UNIT_PRICE = 10_000_000; // 10 cUSDC at 6 decimals

    IERC7984 public immutable token;
    address public immutable supplier;
    address public immutable organizer;
    uint64 public immutable price1;
    uint64 public immutable price2;
    uint64 public immutable price3;
    uint256 public immutable deadline;

    State public state;
    bool public success; // meaningful only once state == Finalized

    struct Member {
        euint64 qty; // effective quantity (0 if out of bounds)
        euint64 budget;
        euint64 deposit; // actual transferred amount, not the requested one
        euint64 pay; // set at close: qty * selected tier price
        euint64 refund; // set at close: deposit - pay
        bool joined;
        bool settled;
    }

    mapping(address => Member) private _members;
    address[] private _memberList;
    euint64 private _totalQty;
    ebool private _successHandle;

    event Joined(address indexed member, uint256 memberCount);
    event RoundClosed(uint256 memberCount);
    event RoundFinalized(bool success);
    event Settled(address indexed member, bool success);

    error WrongState();
    error AlreadyJoined();
    error RoundFull();
    error JoinClosed();
    error NotMember();
    error AlreadySettled();
    error NotOrganizerOrDeadline();
    error BadFinalizeProof();
    error InvalidConfig();

    constructor(
        address token_,
        address supplier_,
        uint64 price1_,
        uint64 price2_,
        uint64 price3_,
        uint256 deadline_
    ) {
        if (token_ == address(0) || supplier_ == address(0)) revert InvalidConfig();
        // Tier prices must be positive, non-increasing with volume, and capped.
        if (price3_ == 0 || price2_ < price3_ || price1_ < price2_ || price1_ > MAX_UNIT_PRICE) {
            revert InvalidConfig();
        }
        if (deadline_ <= block.timestamp) revert InvalidConfig();
        token = IERC7984(token_);
        supplier = supplier_;
        organizer = msg.sender;
        price1 = price1_;
        price2 = price2_;
        price3 = price3_;
        deadline = deadline_;
        _totalQty = FHE.asEuint64(0);
        FHE.allowThis(_totalQty);
    }

    /// @notice Join the round with encrypted quantity, budget and deposit.
    /// The caller must first call `setOperator(address(this), until)` on the
    /// token so the deposit can be pulled. The escrowed deposit is the
    /// *actual* amount returned by confidentialTransferFrom: ERC-7984
    /// transfers are all-or-nothing and silently move zero when the balance
    /// is insufficient instead of reverting, so the requested amount must
    /// never be credited.
    function join(
        externalEuint64 encQty,
        externalEuint64 encBudget,
        externalEuint64 encDeposit,
        bytes calldata inputProof
    ) external {
        if (state != State.Open) revert WrongState();
        if (block.timestamp > deadline) revert JoinClosed();
        if (_members[msg.sender].joined) revert AlreadyJoined();
        if (_memberList.length >= MAX_MEMBERS) revert RoundFull();

        euint64 qty = FHE.fromExternal(encQty, inputProof);
        euint64 budget = FHE.fromExternal(encBudget, inputProof);
        euint64 depositRequested = FHE.fromExternal(encDeposit, inputProof);

        // Clamp out-of-bounds quantities to zero instead of failing the whole
        // round: a zero or absurd quantity cannot grief the other members,
        // and qty * price stays far from euint64 wraparound.
        ebool qtyOk = FHE.and(FHE.ge(qty, FHE.asEuint64(1)), FHE.le(qty, FHE.asEuint64(MAX_QTY_PER_MEMBER)));
        euint64 effQty = FHE.select(qtyOk, qty, FHE.asEuint64(0));

        FHE.allowTransient(depositRequested, address(token));
        euint64 deposit = token.confidentialTransferFrom(msg.sender, address(this), depositRequested);

        Member storage m = _members[msg.sender];
        m.qty = effQty;
        m.budget = budget;
        m.deposit = deposit;
        m.joined = true;
        _memberList.push(msg.sender);

        FHE.allowThis(effQty);
        FHE.allow(effQty, msg.sender);
        FHE.allowThis(budget);
        FHE.allow(budget, msg.sender);
        FHE.allowThis(deposit);
        FHE.allow(deposit, msg.sender);

        _totalQty = FHE.add(_totalQty, effQty);
        FHE.allowThis(_totalQty);

        emit Joined(msg.sender, _memberList.length);
    }

    /// @notice Close the round and compute everything under encryption:
    /// tier selection, per-member payable, budget/deposit coverage, and the
    /// single all-or-nothing success bit, which is made publicly decryptable.
    /// Callable by the organizer at any time, or by anyone after the deadline.
    function closeRound() external {
        if (state != State.Open) revert WrongState();
        if (msg.sender != organizer && block.timestamp <= deadline) revert NotOrganizerOrDeadline();
        state = State.Closed;

        ebool r1 = FHE.ge(_totalQty, FHE.asEuint64(TIER1_QTY));
        ebool r2 = FHE.ge(_totalQty, FHE.asEuint64(TIER2_QTY));
        ebool r3 = FHE.ge(_totalQty, FHE.asEuint64(TIER3_QTY));
        euint64 price = FHE.select(
            r3,
            FHE.asEuint64(price3),
            FHE.select(r2, FHE.asEuint64(price2), FHE.select(r1, FHE.asEuint64(price1), FHE.asEuint64(0)))
        );

        ebool allOk = FHE.asEbool(true);
        for (uint256 i = 0; i < _memberList.length; i++) {
            Member storage m = _members[_memberList[i]];
            euint64 pay = FHE.mul(m.qty, price);
            // Covered by both the member's budget and the deposit actually
            // escrowed; otherwise refund = deposit - pay would wrap.
            ebool ok = FHE.and(FHE.le(pay, m.budget), FHE.le(pay, m.deposit));
            allOk = FHE.and(allOk, ok);
            m.pay = pay;
            m.refund = FHE.sub(m.deposit, pay);
            FHE.allowThis(pay);
            FHE.allowThis(m.refund);
        }

        _successHandle = FHE.and(r1, allOk);
        FHE.allowThis(_successHandle);
        // The one and only public reveal in the whole protocol.
        FHE.makePubliclyDecryptable(_successHandle);

        emit RoundClosed(_memberList.length);
    }

    /// @notice Self-relaying public-decryption callback: anyone fetches the
    /// cleartext success bit plus KMS proof off-chain and submits it here.
    /// The proof is verified on-chain, so the result cannot be forged.
    function finalize(bytes32[] calldata handlesList, bytes calldata abiEncodedCleartexts, bytes calldata decryptionProof)
        external
    {
        if (state != State.Closed) revert WrongState();
        if (handlesList.length != 1 || handlesList[0] != ebool.unwrap(_successHandle)) {
            revert BadFinalizeProof();
        }
        FHE.checkSignatures(handlesList, abiEncodedCleartexts, decryptionProof);
        success = abi.decode(abiEncodedCleartexts, (bool));
        state = State.Finalized;

        if (success) {
            // Supplier learns the aggregate fulfilment quantity only.
            FHE.allow(_totalQty, supplier);
            for (uint256 i = 0; i < _memberList.length; i++) {
                Member storage m = _members[_memberList[i]];
                FHE.allow(m.pay, _memberList[i]);
                FHE.allow(m.refund, _memberList[i]);
            }
        }
        emit RoundFinalized(success);
    }

    /// @notice Pull settlement. On success: encrypted payable to the supplier
    /// and encrypted remainder back to the member. On failure: full deposit
    /// refund. Amounts stay encrypted in both paths.
    function settle() external {
        if (state != State.Finalized) revert WrongState();
        Member storage m = _members[msg.sender];
        if (!m.joined) revert NotMember();
        if (m.settled) revert AlreadySettled();
        m.settled = true;

        if (success) {
            FHE.allowTransient(m.pay, address(token));
            token.confidentialTransfer(supplier, m.pay);
            FHE.allowTransient(m.refund, address(token));
            token.confidentialTransfer(msg.sender, m.refund);
        } else {
            FHE.allowTransient(m.deposit, address(token));
            token.confidentialTransfer(msg.sender, m.deposit);
        }
        emit Settled(msg.sender, success);
    }

    // --- Views (handles only; decryption is ACL-gated off-chain) ---

    function memberCount() external view returns (uint256) {
        return _memberList.length;
    }

    function members() external view returns (address[] memory) {
        return _memberList;
    }

    function getMember(address account)
        external
        view
        returns (euint64 qty, euint64 budget, euint64 deposit, euint64 pay, euint64 refund, bool joined, bool settled)
    {
        Member storage m = _members[account];
        return (m.qty, m.budget, m.deposit, m.pay, m.refund, m.joined, m.settled);
    }

    function totalQtyHandle() external view returns (euint64) {
        return _totalQty;
    }

    function successHandle() external view returns (ebool) {
        return _successHandle;
    }
}
