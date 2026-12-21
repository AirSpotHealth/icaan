# Performance checks

Start with [the benchmark instructions](../bench/README.md). The [test record](wp1-verification.md#mixed-workload) describes the workload, environment and limits of the December 2026 run.

- [Mixed ingestion and map workload](evidence/wp1-mixed-load.json) covers one burst and one minute of sustained traffic from 1,000 synthetic devices with 100 subscribers.
- [Dense tile test](evidence/wp1-dense-map.json) covers local SQL results and timing with 10,000 synthetic venues. The transaction rolls back.

The long-term goals are a usable mobile map within three seconds, visible updates within five seconds and ordinary detail and chart responses within 500 ms at the 95th percentile. Socket delivery measures only part of the update path. Report browser paint, dropped frames and long tasks separately. Record build, device, network, region, dataset and cache state for each comparison.

Physical mobile performance, long-term storage at 365 days of minute samples and recovery to a different host still require separate measurements. Keep provider calls disabled unless the operator has agreed to a test budget.
