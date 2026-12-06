/** Per-test reset of the stateful native doubles from jest.setup.ts. */
import * as SecureStore from 'expo-secure-store';
import * as FileSystem from 'expo-file-system';

beforeEach(() => {
  (SecureStore as unknown as { __store: Map<string, string> }).__store.clear();
  const fs = (FileSystem as unknown as { __fs: { files: Map<string, Uint8Array>; dirs: Set<string>; state: { uploadHandler: unknown } } }).__fs;
  fs.files.clear();
  fs.dirs.clear();
  fs.dirs.add('file:///document');
  fs.state.uploadHandler = null;
});
