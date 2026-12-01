import { createStubBin } from '@zgeoff/testing/bin';

export function createStubCurl(directory: string, downloads: string, callsFile?: string): string {
  const recordCall = callsFile === undefined ? '' : `echo "$*" >> "${callsFile}"\n`;

  return createStubBin(directory, 'curl', {
    script: `#!/usr/bin/env bash
${recordCall}out=""
url=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
source="${downloads}/\${url##*/}"
[ -f "$source" ] || { echo "curl: (22) The requested URL returned error: 404" >&2; exit 22; }
cp "$source" "$out"
`,
  }).path;
}
