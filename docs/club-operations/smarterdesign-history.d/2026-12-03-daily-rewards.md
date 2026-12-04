## Batch Daily Rewards: Challenges and Daily Bonus

| Surface                              | Source                                           | Change                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Daily, Weekly and Monthly Challenges | `src/pages/DailyChallengesPage.tsx`              | Arena mast, steel panels and readouts, linked rewards navigation, reset preferences below the ledger.                                  |
| Daily Bonus                          | `src/pages/DailyBonusPage.tsx`                   | Gift emblem, shared navigation, full-width rewards and a narrow-screen week calendar.                                                  |
| Entry bonus sheet                    | `src/components/daily-bonus/DailyBonusSheet.tsx` | First control receives focus without scrolling. Narrow sheets wrap the week while retaining the existing claim and dismissal controls. |

Claim, reroll, streak freeze, account and notification services retain their existing owners.
