# Vision recall baseline

Fixture provenance: wholly synthetic cases authored for this plan. Baseline source revision: `1bcbeb4bb6a63dfd46fc8707578f9416384d911d`.

The seed provides executable synthetic symbolic entries and session inputs. Labels have not received independent blind review. Held-out cases must remain out of retrieval tuning; this initial set is visible in the repository and therefore cannot support a genuinely blind evaluation by an implementer who has read it. A separately authored withheld set is needed for that evaluation.

The initial symbolic run (`20261130-151430-55e864`) ran eight cases against the seed: two required critical IDs were missed (indirect-01 and conflict-01), and no forbidden IDs were returned. Six of eight cases met their ID expectations. This is a tiny diagnostic sample, not a rollout gate; the conflict fixture is two independently seeded entries, not a validated conflict relationship. Two session cases were not run. No host capability measurement or rollout threshold has been established. Concurrent session-related work was present in the working tree; the symbolic resolver was unchanged from the baseline revision at this run.

The subsequent session evaluation (`20261130-152519-ba6b1d`) created a synthetic session record and checkpoint through the service and found both expected pointers, with unverified trust labels and expansion handles. This run includes concurrent session implementation changes and is therefore not a pre-change baseline. The fixture IDs map to dynamically created record and session IDs; they are not persistent IDs in the store. This evaluation does not establish cross-project session isolation or independent host lifecycle coverage.

After the resolver changes, run `20261130-152635-9f6f08` found the previously missed indirect constraint. Seven of eight symbolic cases met their ID expectations; conflict-01 still missed `rule-deploy`, one critical miss, and zero forbidden IDs appeared. Both session pointers were found. The same visible synthetic cases were used, so this is a comparison on the diagnostic sample, not an independent held-out evaluation. Five fixture tests passed.

The original conflict fixture was invalid evidence of a relationship: it seeded two unrelated entries and described a pending variant as approved. It was corrected to seed a contradictory approved constraint with `variantOf` pointing to the original, and an executable test verifies that relationship and the opposing wording. Run `20261130-153626-c7cebb` still missed the original critical rule for conflict-01; seven of eight symbolic cases met ID expectations and no forbidden IDs appeared. Six fixture tests passed. The historical runs above used the earlier fixture and are not a controlled before/after comparison for conflict-01. This observation tests retrieval of both IDs, not whether the system detects or resolves the contradiction.

Regression run `20261130-153728-a67a1b` confirmed that the matched variant omitted its related critical rule. The regression is explicitly skipped until governed relationship expansion can be implemented and verified for authorization, sensitivity, state, suppression, and overflow. The critical miss remains open.

After a new relationship-expansion implementation, run `20261130-155227-039ed8` passed all eight fixture tests, including the previously failing variant regression. All eight symbolic cases met their ID expectations, and the synthetic private, sensitive and superseded related variants were excluded. These cases test a small fixed sample; the result does not establish comprehensive relationship safety or resolve the independent review and blind evaluation gaps. The previous paragraph records the state at that earlier run, when the regression was skipped.

No actual user data or model service is used. Host lifecycle capability and provider token measurements remain unverified.

## Correction, 2026-11-30 (wave 1)

- Wrong: the symbolic fixture test only logged missing and forbidden IDs, and the session checks sat behind `if` guards, so a recall loss could not fail either test. Runs reported above as "passed" do not show recall; the figures came from the logged output. Both tests now assert recall.
- Removed: the resolver rule that read "make ... available to customers" as a deployment. It was fitted to indirect-01. That case is now covered by a trigger stored on `rule-deploy` in the seed, so it shows trigger matching, not understanding of indirect wording.
- Every case, including those labelled held-out, is visible to the implementer. None of this is held-out evidence.
- No rollout trial has run.
