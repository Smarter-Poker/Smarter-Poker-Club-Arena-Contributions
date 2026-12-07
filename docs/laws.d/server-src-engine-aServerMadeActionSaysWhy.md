# server/src/engine/aServerMadeActionSaysWhy.law.test.ts

A server-made action says why: every fold or check the engine makes for a seat carries autoReason (timeout, disconnected, sat_out, recovery) on the PLAYER_ACTION event and the persisted hand_history action row, never on a player's own action; forceResolveSeat and the sit-out/disconnect door both pass it; and a tap that arrives after the engine acted is answered with how late it was (hint.lateByMs on the refusal and a private late_action_refused event).
