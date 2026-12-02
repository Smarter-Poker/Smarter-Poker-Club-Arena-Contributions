# server/src/engine/aRefusedMustMoveDoesNotDeferTheDeal.law.test.ts

A terminally refused must-move (such as destination_refused / OPERATOR_FLOOR_PARKED) returns true from announcePendingSeatMoves without triggering the 3-second unresolved-move sleep or re-announcing the cancelled row, while non-terminal, held, frozen, and transient moves still return false.
