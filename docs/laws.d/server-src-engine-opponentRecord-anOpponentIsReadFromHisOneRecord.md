# server/src/engine/opponentRecord/anOpponentIsReadFromHisOneRecord.law.test.ts

With opponentRecordIsOnePerPlayer on (default OFF), the record decision path makes no database call and never waits, no record key or read is filed by table, seat, shard, worker or decision fence, and every family of a player is loaded at sit-down so a first hand of a new game reads his other games (mutation-checked).
