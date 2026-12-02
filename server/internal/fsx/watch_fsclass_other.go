//go:build !linux && !darwin && !windows

package fsx

func autoNativeOK(string, string) bool { return false }
