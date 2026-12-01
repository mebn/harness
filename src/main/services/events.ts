export * from "@shared/events";

/** Sends an event to every window. Abstracted so services don't depend on Electron. */
export type Emitter = (name: string, data?: unknown) => void;
