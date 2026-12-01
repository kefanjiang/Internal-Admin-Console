1. 
This release fails because rolling deployment means old and new instances run at the same time. Once display_name is dropped, the old instances still using it start throwing errors, and while both versions are live they write to different columns, so the data drifts apart. Dropping the column also deletes its data, so you can't roll back to the old code.

The safe way is to add full_name first, deploy code that writes to both columns, and backfill the existing data. Then switch reads over to full_name, and once that's stable, stop writing to display_name. Drop the old column last, in its own release. That way every step stays compatible with the version before it.

2. 
5-second TTL only shrinks the window. The problem is the order of writes, not how long the entry lives. For up to 5 seconds after B succeeds, a reader can still get ACTIVE for a revoked certificate, so the bug is still there.
Use cache leases, or don't cache the status field at all.

3.
Each /report request now makes up to four calls to B that each time out at 100 ms, so it holds a worker for about 400 ms instead of 20. Fifty workers can then serve only about 125 requests a second against 1,000 arriving, so every worker ends up stuck waiting on B. Unrelated endpoints share those same workers and stop responding. Retries make it worse: B gets up to 4,000 calls a second instead of 1,000, which slows it further and keeps it from recovering.

To fix it, give /report its own small concurrency limit so it can never take more than a few workers. Put a circuit breaker on calls to B so it stops calling B and fails fast while B is unhealthy. Allow at most one retry, with backoff and jitter, and cap the total time each request spends on B. Reject extra /report requests straight away instead of queueing them.