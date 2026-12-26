// Register the per-study use cases here when they become available.
const jobs: Array<() => Promise<void>> = [];

export async function runJobs() {
  const results = await Promise.allSettled(jobs.map(job => job()));
  if (results.some(result => result.status === 'rejected')) {
    throw new Error('Scheduled work failed');
  }
}
