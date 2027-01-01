// Loaded before the app with `node --import ./dist/otel.js`, so the HTTP, Fastify and pg
// instrumentations can patch those modules as they load. Exports go to any OTLP endpoint
// (OTEL_EXPORTER_OTLP_ENDPOINT); with none set, telemetry is off and costs nothing.

import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";

if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME ?? "riskdesk", [ATTR_SERVICE_VERSION]: "1.0.0" }),
    traceExporter: new OTLPTraceExporter(),
    metricReaders: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter(), exportIntervalMillis: 10_000 })],
    instrumentations: [getNodeAutoInstrumentations({ "@opentelemetry/instrumentation-fs": { enabled: false }, "@opentelemetry/instrumentation-dns": { enabled: false } })],
  });
  sdk.start();
  // main.ts closes the server and the pool first. The last export then gets three seconds: an
  // unreachable collector mustn't hold up a deploy.
  process.once("beforeExit", () => {
    setTimeout(() => process.exit(0), 3_000);
    void sdk.shutdown().finally(() => process.exit(0));
  });
}
