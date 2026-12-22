import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createPromptOptimizer } from "../src/prompt-optimizer.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const BASE_OUTPUT = `integrated_multimodal_description:
[Shot 1] A woman stands by the window in soft morning light.

overall_soundscape:
Quiet room tone and distant traffic.

non_diegetic_music:
N/A`;

test("H3 skill documents the local cfg=1 prompt rules", () => {
  const skill = fs.readFileSync(path.join(root, "prompts", "skills", "h3-prompt-writing", "SKILL.md"), "utf8");
  assert.match(skill, /## Local H3 Compatibility Rules \(VDN \/ cfg=1\)/);
  for (const needle of [
    "Describe positively",
    "<Picture 1>",
    "one continuous locked-off shot from a tripod",
    "do not ban `cinematic` outright",
    "do not run a blanket find-and-replace",
    "I2VA, FL2VA, L2VA, and Ref2VA must reference their real keyframe or reference inputs",
  ]) {
    assert.ok(skill.includes(needle), `SKILL.md missing: ${needle}`);
  }
  assert.equal(/keyframe-only prompts must contain no/i.test(skill), false, "keyframe modes must use Picture labels");
});

test("local H3 optimize injects the local compatibility rules into the workflow system prompt", async () => {
  // 模板文件的 system_prompt 是 ["2", 1] 链接（由增强节点输出），规则由 prompt-optimizer 在提交前注入；
  // 所以按真实提交路径断言，而不是读模板里的静态字段（后者早就不存在了）。
  let submitted = null;
  const optimizer = createPromptOptimizer({
    config: { rootDir: root },
    comfy: {
      submit: async (workflow) => {
        submitted = workflow;
        return { promptId: "h3-rules-test" };
      },
      history: async () => ({ status: { completed: true }, outputs: { "4": { text: [BASE_OUTPUT] } } }),
    },
    logger: null,
  });
  await optimizer.optimize({ prompt: "人物看向镜头", mode: "文生视频(T2VA)", duration: 5, engine: "local" });
  assert.ok(submitted, "workflow was not submitted");
  const systemPrompt = submitted["3"].inputs.system_prompt;
  assert.equal(typeof systemPrompt, "string");
  for (const needle of ["cfg=1", "正面描述", "<Picture N>", "参考标签", "locked-off shot", "cinematic", "不改写台词"]) {
    assert.ok(systemPrompt.includes(needle), `system prompt missing: ${needle}`);
  }
});
