/**
 * 事件总线：只做通知，不承载可靠性。
 * 订阅返回 disposer，交给内核在卸载时逆序拆除。
 */

export type EventHandler = (payload: unknown) => void;

export interface EventBus {
  on(name: string, handler: EventHandler): () => void;
  emit(name: string, payload: unknown): void;
}

export function createEventBus(): EventBus {
  const handlersByName = new Map<string, Set<EventHandler>>();
  return {
    on(name, handler) {
      const handlers = handlersByName.get(name) ?? new Set<EventHandler>();
      handlers.add(handler);
      handlersByName.set(name, handlers);
      return () => {
        handlers.delete(handler);
        if (handlers.size === 0) handlersByName.delete(name);
      };
    },
    emit(name, payload) {
      const handlers = handlersByName.get(name);
      if (!handlers) return;
      for (const handler of [...handlers]) handler(payload);
    },
  };
}
