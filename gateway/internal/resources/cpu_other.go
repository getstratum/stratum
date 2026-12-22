//go:build !unix

package resources

// CPUSeconds is not measured outside Unix; the gateway runs on Linux.
func CPUSeconds() float64 { return 0 }
