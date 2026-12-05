# Wallet: Add Chips asks your agent, and no rail above the wallet

Owner, 2026-12-05:

- "the add chips button should open up to a message to the users upline agent,
  not where it currently is, and it should have the message 'pre filled' with
  'I would like to add some more chips please' in ghost writing, that they can
  touch to add or type there own message."
- "all of these clickable words at the top should not be there, remove them."

## What changed

- **Add Chips** (club in context) reads the agent the player is under in that
  club (`club_members.agent_id`, `src/services/AddChipsRequest.ts`) and opens
  `/messages?recipientId=<agent>&suggest=I Would Like To Add Some More Chips Please`.
  NavigateToMessenger carries both to the Hub messenger, which shows the
  suggestion as ghost writing in that thread only: tap it to use it, or type
  your own. Nothing sends until Send (World Hub PR, same day). A member with
  no agent in the club still lands on the club cashier; no club still opens
  the explainer sheet.
- The World Hub also stopped filing a player-to-their-agent thread under the
  agent's Message Requests, so the request is seen.
- **The Rewards Circuit rail** (Overview, Wallet, Transactions, VIP, Rakeback,
  ...) is no longer printed above `/wallet`. The wallet carries its own tabs
  and doors; the sibling pages keep the rail, which still lists Wallet.

Pinned by `tests/the-wallet-add-chips-asks-the-agent.test.ts`.
