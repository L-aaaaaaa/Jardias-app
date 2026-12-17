/**
 * 一次性创建监理角色（幂等）：写 character_data/监理 的 config 与经验文档。
 * 不调用模型，不启动服务器；创建后由界面/消息/时策唤醒。
 */

import { join } from "node:path";
import { createCharacterDirectory } from "../src/character/create.ts";
import { SUPERVISOR_OPERATING_PROMPT } from "../src/character/supervisor-prompt.ts";

const root = process.env.JARDIAS_CHARACTERS ?? join(process.cwd(), "character_data");
const result = createCharacterDirectory({
  rootDirectory: root,
  name: "监理",
  systemPrompt: SUPERVISOR_OPERATING_PROMPT,
  identity: {
    system_prompt: SUPERVISOR_OPERATING_PROMPT,
    title: "监理",
    traits: "只审不做，超时主动询问",
  },
});

console.log(result.created ? `已创建监理角色：${result.directory}` : `监理角色已存在：${result.directory}`);
