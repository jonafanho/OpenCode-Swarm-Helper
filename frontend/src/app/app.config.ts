import {provideHttpClient} from "@angular/common/http";
import {ApplicationConfig, provideZonelessChangeDetection} from "@angular/core";
import {provideAnimationsAsync} from "@angular/platform-browser/animations/async";
import {provideRouter, withComponentInputBinding} from "@angular/router";
import {provideTransloco} from "@jsverse/transloco";
import {ConfirmationService, MessageService} from "primeng/api";
import {providePrimeNG} from "primeng/config";
import Aura from "@primeuix/themes/aura";
import {definePreset} from "@primeuix/themes";
import {routes} from "./app.routes";
import {TranslocoHttpLoader} from "./core/i18n/transloco.loader";

const BluePreset = definePreset(Aura, {
	semantic: {
		primary: {
			50: "{blue.50}",
			100: "{blue.100}",
			200: "{blue.200}",
			300: "{blue.300}",
			400: "{blue.400}",
			500: "{blue.500}",
			600: "{blue.600}",
			700: "{blue.700}",
			800: "{blue.800}",
			900: "{blue.900}",
			950: "{blue.950}",
		},
	},
});

export const appConfig: ApplicationConfig = {
	providers: [
		provideZonelessChangeDetection(),
		provideAnimationsAsync(),
		provideRouter(routes, withComponentInputBinding()),
		provideHttpClient(),
		providePrimeNG({
			theme: {
				preset: BluePreset,
				options: {
					darkModeSelector: ".app-dark",
				},
			},
		}),
		provideTransloco({
			config: {
				availableLangs: ["en"],
				defaultLang: "en",
				reRenderOnLangChange: false,
				prodMode: true,
				fallbackLang: "en",
				missingHandler: {
					logMissingKey: true,
					useFallbackTranslation: true,
					allowEmpty: false,
				},
			},
			loader: TranslocoHttpLoader,
		}),
		MessageService,
		ConfirmationService,
	],
};
