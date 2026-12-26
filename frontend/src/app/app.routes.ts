import {Routes} from "@angular/router";

export const routes: Routes = [
	{
		path: "",
		pathMatch: "full",
		redirectTo: "config",
	},
	{
		path: "config",
		loadComponent: () => import("./features/config/config-page.component").then((m) => m.ConfigPageComponent),
	},
	{
		path: "generate",
		loadComponent: () => import("./features/generate/generate-page.component").then((m) => m.GeneratePageComponent),
	},
	{
		path: "updates",
		loadComponent: () => import("./features/updates/updates-page.component").then((m) => m.UpdatesPageComponent),
	},
	{
		path: "**",
		redirectTo: "config",
	},
];
