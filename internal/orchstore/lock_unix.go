//go:build !windows && !js && !android && !ios

package orchstore

import (
	"fmt"
	"golang.org/x/sys/unix"
	"os"
)

func lockStore(path string) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		return nil, fmt.Errorf("orchestration store is already owned: %w", err)
	}
	return f, nil
}
func unlockStore(f *os.File) { _ = unix.Flock(int(f.Fd()), unix.LOCK_UN); _ = f.Close() }
