//go:build darwin

package fsx

// autoNativeOK returns false on macOS: fsnotify uses kqueue, which opens a
// descriptor per watched file and has no FSEvents backend. Auto polls here;
// callers that know a directory is small can request WatchNative explicitly.
func autoNativeOK(string, string) bool { return false }
