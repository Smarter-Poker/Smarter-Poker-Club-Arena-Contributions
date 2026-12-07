# A refused streak reward survives a missed day

The login recorder reset the current streak to one before checking whether the previous run had earned a milestone. A player who returned after missing a day could lose a 30-day reward that the wallet had previously refused.

Migration `20261207224220` lets the next counted login use the prior server-counted streak, including when the new run starts at one. If the issuer is still unavailable, the login keeps the proven progress on the locked achievement. A later counted login can then retry through the existing issuer. The issuer controls caps and the single ledger reference per player and achievement. The migration itself issues no diamonds. A repeat visit on the same UTC day still exits before any write.

The native achievement test covers a refused 30th-day award under the old recorder, a missed day while issuance is still frozen, and a single 100-diamond credit after the freeze lifts. It checks repeat visits on the recovery day and the following counted day.
