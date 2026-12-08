# server/src/engine/opponentRecord/anOpponentRecordLearnsOnlyShownCards.law.test.ts

The one opponent record's writer reads hole cards only from the hand's own showdown reveal (unmucked showdown entries, cards every player at the table saw): never mucked or unshown cards, a fold-win's cards, a Horse's private cards or hand_history players[].cards. Real hand shapes (muck, fold-win, run-it-twice, all-in reveal, uncalled bet) are tested; feeding any other card source fails (mutation-checked).
