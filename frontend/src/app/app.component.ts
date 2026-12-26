import {Component, inject, signal} from "@angular/core";
import {takeUntilDestroyed} from "@angular/core/rxjs-interop";
import {Title} from "@angular/platform-browser";
import {NavigationEnd, Router, RouterOutlet} from "@angular/router";
import {TranslocoPipe, TranslocoService} from "@jsverse/transloco";
import {ConfirmationService} from "@openng/optimus-ui/api";
import {ConfirmDialog} from "@openng/optimus-ui/confirmdialog";
import {Tab, TabList, Tabs} from "@openng/optimus-ui/tabs";
import {Toast} from "@openng/optimus-ui/toast";
import {Toolbar} from "@openng/optimus-ui/toolbar";
import {filter} from "rxjs";

@Component({
	selector: "app-root",
	imports: [RouterOutlet, TranslocoPipe, Toolbar, Toast, ConfirmDialog, Tabs, TabList, Tab],
	templateUrl: "./app.component.html",
	styleUrl: "./app.component.scss",
})
export class AppComponent {
	private readonly title = inject(Title);
	private readonly transloco = inject(TranslocoService);
	private readonly router = inject(Router);

	readonly activeTab = signal(this.currentTab(this.router.url));

	// ConfirmationService is injected to ensure feature components can use confirm dialogs.
	constructor(_confirmation: ConfirmationService) {
		this.transloco.selectTranslate("app.title").subscribe((value) => this.title.setTitle(value));
		this.router.events.pipe(
			filter((event): event is NavigationEnd => event instanceof NavigationEnd),
			takeUntilDestroyed(),
		).subscribe((event) => {
			this.activeTab.set(this.currentTab(event.urlAfterRedirects));
		});
	}

	onTabChange(value: string | number | undefined): void {
		if (typeof value !== "string") {
			return;
		}
		this.activeTab.set(value);
		void this.router.navigateByUrl(value);
	}

	private currentTab(url: string): string {
		const path = url.split("?")[0]?.split("#")[0] ?? "";
		if (path.startsWith("/generate")) {
			return "/generate";
		}
		if (path.startsWith("/updates")) {
			return "/updates";
		}
		return "/config";
	}
}
