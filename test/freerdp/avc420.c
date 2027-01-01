/* The shadow server sends AVC420 only to clients of 2013, and AVC444 to newer
 * ones. Other servers, macrdp among them, send AVC420 to everybody. Preloaded,
 * this turns the choice for AVC444 into one for AVC420. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <freerdp/settings.h>

BOOL freerdp_settings_set_bool(rdpSettings* settings, FreeRDP_Settings_Keys_Bool id, BOOL value)
{
	static BOOL (*set)(rdpSettings*, FreeRDP_Settings_Keys_Bool, BOOL);
	if (!set)
		*(void**)&set = dlsym(RTLD_NEXT, "freerdp_settings_set_bool");
	if (id == FreeRDP_GfxAVC444 || id == FreeRDP_GfxAVC444v2)
		return set(settings, id, FALSE) && set(settings, FreeRDP_GfxH264, TRUE);
	return id == FreeRDP_GfxH264 ? TRUE : set(settings, id, value);
}
