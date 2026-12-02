//go:build !js && !android && !ios

package workbench

// Shutdown closes all agent processes and terminals owned by the workbench.
func Shutdown() {
	closeAllPi()
	closeAllACP()
	acpArchiveWrites.Wait()
	closeAllTerminals()
	securityPolicyWrites.Wait()
	flushConfigAtExit()
	configWrites.Wait()
	favoriteWrites.Wait()
	announcementWrites.Wait()
	taskWrites.Wait()
	pluginConfigWrites.Wait()
	pluginFileWrites.Wait()
	sessionDraftWrites.Wait()
	notificationHistoryWrites.Wait()
	videoJobWrites.Wait()
	wechatWrites.Wait()
}
