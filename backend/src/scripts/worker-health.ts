import 'dotenv/config';
import { isLocalGenerationWorkerHealthy } from '../queue/workerHeartbeat';

// Independent of HTTP and the API container. Fresh heartbeat requires a running
// consumer with healthy Redis/configuration; another replica cannot mask it.
void isLocalGenerationWorkerHealthy().then(
  healthy => { process.exitCode = healthy ? 0 : 1; },
  () => { process.exitCode = 1; },
);
