// Runs impz's grant filter, copied from impz commit 5a70e5c7d, over the requests git and gh send
// for one repo, under the filter atc's design would grant. Prints one NDJSON line per request.
// Usage: git -C <impz> show 5a70e5c7d:packages/daemon/src/network/broker/tls/is-request-in-filter.ts > <copy>
//        bun filter-probe.ts <copy>
const [copy] = process.argv.slice(2);

if (copy === undefined) {
  throw new Error('usage: bun filter-probe.ts <copy of is-request-in-filter.ts>');
}

const { isRequestInFilter } = await import(copy);

// The filter one grant carries. impd applies it on every host of the secret's rules: github.com,
// api.github.com and uploads.github.com.
const FILTERS = {
  'api-only': { paths: ['/repos/acme/widgets/**'] },
  'api-and-git': {
    paths: [
      '/repos/acme/widgets/**',
      '/acme/widgets.git/**',
      '/acme/widgets/info/refs',
      '/acme/widgets/git-upload-pack',
      '/acme/widgets/git-receive-pack',
    ],
  },
};

// The path is what the URL parser leaves, as the broker passes it: the query is not part of it.
const REQUESTS: readonly [string, string, string, string][] = [
  ['git clone, .git remote', 'github.com', 'GET', '/acme/widgets.git/info/refs'],
  ['git clone, .git remote', 'github.com', 'POST', '/acme/widgets.git/git-upload-pack'],
  ['git push, .git remote', 'github.com', 'POST', '/acme/widgets.git/git-receive-pack'],
  ['git clone, remote without .git', 'github.com', 'GET', '/acme/widgets/info/refs'],
  ['git push, remote without .git', 'github.com', 'POST', '/acme/widgets/git-receive-pack'],
  ['git LFS batch', 'github.com', 'POST', '/acme/widgets.git/info/lfs/objects/batch'],
  ['git clone, owner in another case', 'github.com', 'GET', '/Acme/widgets.git/info/refs'],
  ['git clone of another repo', 'github.com', 'GET', '/acme/gadgets.git/info/refs'],
  ['REST: read an issue', 'api.github.com', 'GET', '/repos/acme/widgets/issues/1'],
  ['REST: open a pull request', 'api.github.com', 'POST', '/repos/acme/widgets/pulls'],
  ['REST: the repo itself', 'api.github.com', 'GET', '/repos/acme/widgets'],
  ['REST: another repo', 'api.github.com', 'GET', '/repos/acme/gadgets'],
  ['GraphQL: gh pr create, gh pr view, gh repo view', 'api.github.com', 'POST', '/graphql'],
  ['REST: the token user (gh auth status)', 'api.github.com', 'GET', '/user'],
  ['REST: search issues (gh search)', 'api.github.com', 'GET', '/search/issues'],
  [
    'REST: an encoded slash in the repo segment',
    'api.github.com',
    'GET',
    '/repos/acme/widgets%2F..%2Fgadgets',
  ],
  ['release asset upload', 'uploads.github.com', 'POST', '/repos/acme/widgets/releases/1/assets'],
];

for (const [name, filter] of Object.entries(FILTERS)) {
  for (const [what, host, method, path] of REQUESTS) {
    process.stdout.write(
      `${JSON.stringify({ filter: name, what, host, method, path, sent: isRequestInFilter(filter, method, path) })}\n`,
    );
  }
}
