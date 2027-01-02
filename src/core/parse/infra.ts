/**
 * Pure infrastructure config fact normalization and transport derivation for
 * pragma 1.0.0-alpha1. Zero filesystem I/O (file/text loaders live in `src/io/`).
 */

import type { V1KnownVia } from "../../contracts/index";
import { queueResSrn } from "../../contracts/index";
import { deepestWithin, dirName } from "../v2/paths";
import {
  logicalWranglerName,
  serviceExposure,
  type ServiceExposure,
  type ServiceWranglerConfig,
} from "./wrangler-facts";

export interface ServiceInfraFacts {
  readonly service: string;
  readonly configFile: string;
  readonly exposure: ServiceExposure;
  /** Binding name -> logical target service name. */
  readonly serviceBindings: ReadonlyMap<string, string>;
  /** Logical target service name -> sorted binding names declared in config. */
  readonly targetToBindings: ReadonlyMap<string, readonly string[]>;
  /** Queue binding name -> `srn:res:cloudflare/queue/<name>`. */
  readonly queueProducerBindings: ReadonlyMap<string, string>;
  readonly queueProducers: ReadonlySet<string>;
  readonly queueConsumers: ReadonlySet<string>;
  readonly queueDlqs: ReadonlySet<string>;
}

/** A Worker config that is there and cannot be read. */
export interface InfraProblem {
  readonly service: string;
  readonly file: string;
  readonly what: string;
}

/** Extract pure v1 infra facts from a parsed `ServiceWranglerConfig`. */
export function buildServiceInfraFacts(cfg: ServiceWranglerConfig): ServiceInfraFacts {
  const exposure = serviceExposure(cfg);
  const serviceBindings = new Map<string, string>();
  const targetBuckets = new Map<string, Set<string>>();
  const queueProducerBindings = new Map<string, string>();
  const queueProducers = new Set<string>();
  const queueConsumers = new Set<string>();
  const queueDlqs = new Set<string>();

  for (const scope of cfg.scopes) {
    for (const svc of scope.services) {
      const logicalSvc = logicalWranglerName(svc.service, cfg.envKeys);
      serviceBindings.set(svc.binding, logicalSvc);
      const set = targetBuckets.get(logicalSvc) ?? new Set<string>();
      set.add(svc.binding);
      targetBuckets.set(logicalSvc, set);
    }
    for (const prod of scope.queue_producers) {
      const qSrn = queueResSrn(logicalWranglerName(prod.queue, cfg.envKeys));
      queueProducerBindings.set(prod.binding, qSrn);
      queueProducers.add(qSrn);
    }
    for (const cons of scope.queue_consumers) {
      queueConsumers.add(queueResSrn(logicalWranglerName(cons.queue, cfg.envKeys)));
      if (cons.dead_letter_queue) {
        queueDlqs.add(queueResSrn(logicalWranglerName(cons.dead_letter_queue, cfg.envKeys)));
      }
    }
  }

  const targetToBindings = new Map<string, readonly string[]>();
  for (const [svc, set] of targetBuckets) {
    targetToBindings.set(svc, [...set].sort());
  }

  return {
    service: cfg.service,
    configFile: cfg.file,
    exposure,
    serviceBindings,
    targetToBindings,
    queueProducerBindings,
    queueProducers,
    queueConsumers,
    queueDlqs,
  };
}

/** Derive `via` for a client call from source service infra facts when unambiguous. */
export function deriveClientVia(
  infra: ServiceInfraFacts | undefined,
  targetSrn: string,
  targetService: string | null,
): V1KnownVia | null {
  if (!infra) return null;
  if (infra.queueProducers.has(targetSrn)) return "queue:push";
  if (targetService && infra.targetToBindings.has(targetService)) return "binding";
  return null;
}

/**
 * Configs governing a `(service, file)` site. When two Workers share a service name, the config
 * whose directory encloses `file` wins; if none encloses it, every config for that service applies.
 */
export function resolveServiceInfra(
  workspace: {
    readonly infraByService: ReadonlyMap<string, ServiceInfraFacts>;
    readonly infraConfigs?: readonly ServiceInfraFacts[] | undefined;
  },
  service: string,
  file?: string,
): readonly ServiceInfraFacts[] {
  const matching = workspace.infraConfigs?.filter((c) => c.service === service) ?? [];
  if (matching.length === 0) {
    const single = workspace.infraByService.get(service);
    return single ? [single] : [];
  }
  if (file !== undefined) {
    const owned = deepestWithin(matching, file, (c) => dirName(c.configFile));
    if (owned) return [owned];
  }
  return matching;
}

/** Combine binding maps when a source file sits outside multiple Workers sharing one service name. */
export function mergeRawTransportInfra(infras: readonly ServiceInfraFacts[]): ServiceInfraFacts | undefined {
  if (infras.length <= 1) return infras[0];
  const serviceBindings = new Map<string, string>();
  const queueProducerBindings = new Map<string, string>();
  for (const infra of infras) {
    for (const [k, v] of infra.serviceBindings) serviceBindings.set(k, v);
    for (const [k, v] of infra.queueProducerBindings) queueProducerBindings.set(k, v);
  }
  return { ...infras[0]!, serviceBindings, queueProducerBindings };
}
