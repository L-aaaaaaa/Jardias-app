/**
 * 角色注册表：名字 → 角色，每个角色一份串行 runner。
 */

import type { Clock } from "../common/clock.ts";
import type { Character } from "./character.ts";
import type { CharacterRunner, TurnResponder } from "./character-runner.ts";
import { createCharacterRunner } from "./character-runner.ts";

export interface CharacterRegistry {
  add(character: Character): void;
  get(name: string): Character;
  runnerOf(name: string): CharacterRunner;
  names(): string[];
}

export interface CharacterRegistryOptions {
  responder: TurnResponder;
  clock: Clock;
}

export function createCharacterRegistry(options: CharacterRegistryOptions): CharacterRegistry {
  const characters = new Map<string, Character>();
  const runners = new Map<string, CharacterRunner>();
  function requireCharacter(name: string): Character {
    const character = characters.get(name);
    if (!character) throw new Error(`角色不存在: ${name}`);
    return character;
  }
  return {
    add(character) {
      if (characters.has(character.name)) throw new Error(`角色名重复: ${character.name}`);
      characters.set(character.name, character);
      runners.set(
        character.name,
        createCharacterRunner({ character, responder: options.responder, clock: options.clock }),
      );
    },
    get: requireCharacter,
    runnerOf(name) {
      requireCharacter(name);
      const runner = runners.get(name);
      if (!runner) throw new Error(`角色 ${name} 没有 runner`);
      return runner;
    },
    names() {
      return [...characters.keys()];
    },
  };
}
