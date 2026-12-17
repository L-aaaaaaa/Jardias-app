/**
 * 直觉层公共 API。
 *
 * 宿主只需要：
 *   import { createInstinctService } from "./instinct/index.ts";
 *   const instinct = createInstinctService({ ledger: (event) => appendCallEvent(...) });
 *   const result = await instinct.call({ capability: "address-gate", character, turnId, input });
 */

export { BUILTIN_CAPABILITIES, createCapabilityRegistry } from "./capabilities.ts";
export { createFakeInstinctProvider, type FakeInstinctProviderOptions, type FakeInstinctOutput } from "./fake-provider.ts";
export { createHttpInstinctProvider } from "./http-provider.ts";
export { createInstinctService } from "./service.ts";
export {
  INSTINCT_DEFAULTS,
  INSTINCT_ENV,
  InstinctProviderError,
  type AddressGateInput,
  type ClassifyUtteranceInput,
  type HttpInstinctProviderOptions,
  type InstinctCallResult,
  type InstinctCapabilityDefinition,
  type InstinctCapabilityName,
  type InstinctClock,
  type InstinctEnvironment,
  type InstinctFailure,
  type InstinctFailureCode,
  type InstinctInputMap,
  type InstinctLedgerEvent,
  type InstinctLedgerSink,
  type InstinctOutput,
  type InstinctOutputMap,
  type InstinctPricing,
  type InstinctProvider,
  type InstinctProviderRequest,
  type InstinctProviderResponse,
  type InstinctRequest,
  type InstinctRequestBase,
  type InstinctService,
  type InstinctServiceOptions,
  type InstinctSuccess,
  type InstinctTokenUsage,
  type InstinctUsageRecord,
  type InstinctValidation,
  type PointerGroundingInput,
  type PointerGroundingOutput,
  type StepDoneInput,
} from "./types.ts";
