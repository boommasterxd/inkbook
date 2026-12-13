import type { BridgeExportAcknowledgement, BridgeSuccess } from "./bridge-messages";
import { type ExportIdentity, exportIdentityKey } from "../../protocol";
import type { WorkerBridgeEndpoint } from "./worker-bridge-contracts";

/** The worker retains each export until its recipient reports acceptance or rejection. */
export class ExportReceipts {
  readonly #messages = new Map<string, BridgeSuccess>();

  public constructor(private readonly endpoint: WorkerBridgeEndpoint) {}

  public retain(message: BridgeSuccess): void {
    if (message.result.type !== "export-success-wire") {
      return;
    }
    const key = exportIdentityKey(message.result);
    const previous = this.#messages.get(key);
    if (previous !== undefined) {
      this.acknowledgeMessage(previous, false);
    }
    this.#messages.set(key, message);
  }

  public acknowledge(identity: ExportIdentity, accepted: boolean): void {
    const key = exportIdentityKey(identity);
    const message = this.#messages.get(key);
    if (message !== undefined) {
      this.#messages.delete(key);
      this.acknowledgeMessage(message, accepted);
    }
  }

  public acknowledgeMessage(message: BridgeSuccess, accepted: boolean): void {
    if (message.result.type !== "export-success-wire") {
      return;
    }
    const acknowledgement: BridgeExportAcknowledgement = {
      accepted,
      exportGeneration: message.result.exportGeneration,
      modelRevision: message.result.modelRevision,
      requestId: message.requestId,
      sessionId: message.result.sessionId,
      type: "inkbook-worker-export-acknowledgement",
      workerEpoch: message.result.workerEpoch,
    };
    this.endpoint.postMessage(acknowledgement, []);
  }

  public rejectPending(): void {
    for (const message of this.#messages.values()) {
      this.acknowledgeMessage(message, false);
    }
  }

  public clear(): void {
    this.#messages.clear();
  }
}
