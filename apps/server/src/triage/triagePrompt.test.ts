import { assert, it } from "@effect/vitest";

import { TRIAGE_PLAYBOOK } from "./triagePrompt.ts";

it("uses the fork repository and installed CLI guidance", () => {
  assert.include(TRIAGE_PLAYBOOK, "https://github.com/Wjq1024/t3code");
  assert.notInclude(TRIAGE_PLAYBOOK, "pingdotgg/t3code");
  assert.notMatch(TRIAGE_PLAYBOOK, /\bnpx\s+t3/);
  assert.include(TRIAGE_PLAYBOOK, 'called "Installed version"');
  assert.include(
    TRIAGE_PLAYBOOK,
    "https://github.com/Wjq1024/t3code/issues/new?template=via-triage.yml",
  );
  assert.notInclude(TRIAGE_PLAYBOOK, ".github/triage/PLAYBOOK.md");
  assert.notInclude(TRIAGE_PLAYBOOK, "raw.githubusercontent.com");
});
