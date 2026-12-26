import {DatePipe} from "@angular/common";
import {Component, computed, inject, OnInit, signal} from "@angular/core";
import type {UpdateApplyResponse, UpdateCheckResult, UpdateStatusResponse} from "@opencode-swarm-helper/shared";
import {TranslocoPipe, TranslocoService} from "@jsverse/transloco";
import {ConfirmationService, MessageService} from "@openng/optimus-ui/api";
import {Button} from "@openng/optimus-ui/button";
import {Card} from "@openng/optimus-ui/card";
import {Message} from "@openng/optimus-ui/message";
import {Tag} from "@openng/optimus-ui/tag";
import {ApiService} from "../../core/api/api.service";
import {errorCodeTranslationKey, toAppApiError} from "../../core/api/api-error";
import {CommandResultComponent} from "../../shared/command-result/command-result.component";

@Component({
	selector: "app-updates-page",
	imports: [DatePipe, TranslocoPipe, Button, Card, Message, Tag, CommandResultComponent],
	templateUrl: "./updates-page.component.html",
})
export class UpdatesPageComponent implements OnInit {
	private readonly api = inject(ApiService);
	private readonly translate = inject(TranslocoService);
	private readonly messages = inject(MessageService);
	private readonly confirmation = inject(ConfirmationService);

	readonly loading = signal(false);
	readonly checking = signal(false);
	readonly applying = signal(false);
	readonly status = signal<UpdateStatusResponse | null>(null);
	readonly lastCheck = signal<UpdateCheckResult | null>(null);
	readonly lastApply = signal<UpdateApplyResponse | null>(null);
	readonly pageError = signal<string | null>(null);

	readonly currentResult = computed(() => this.lastCheck() ?? this.status()?.result ?? null);
	readonly hasUpdates = computed(() => this.currentResult()?.hasUpdates ?? false);

	ngOnInit(): void {
		this.loadStatus();
	}

	loadStatus(): void {
		this.loading.set(true);
		this.pageError.set(null);
		this.api.getUpdateStatus().subscribe({
			next: (status) => {
				this.status.set(status);
				this.loading.set(false);
			},
			error: (error: unknown) => {
				this.loading.set(false);
				this.pageError.set(this.describeError(error));
			},
		});
	}

	check(): void {
		this.checking.set(true);
		this.pageError.set(null);
		this.api.checkForUpdates().subscribe({
			next: (result) => {
				this.lastCheck.set(result);
				this.checking.set(false);
				this.refreshStatusSilently();
				const detail = result.hasUpdates
					? this.translate.translate("updates.checkedUpdatesFound")
					: this.translate.translate("updates.checkedCurrent");
				this.messages.add({
					severity: result.hasUpdates ? "info" : "success",
					summary: this.translate.translate("updates.checkedToast"),
					detail,
				});
			},
			error: (error: unknown) => {
				this.checking.set(false);
				const detail = this.describeError(error);
				this.pageError.set(detail);
				this.messages.add({
					severity: "error",
					summary: this.translate.translate("updates.checkFailed"),
					detail,
				});
			},
		});
	}

	confirmApply(): void {
		this.confirmation.confirm({
			header: this.translate.translate("updates.applyConfirmHeader"),
			message: this.translate.translate("updates.applyConfirmMessage"),
			icon: "pi pi-exclamation-triangle",
			acceptLabel: this.translate.translate("updates.applyConfirmAccept"),
			rejectLabel: this.translate.translate("updates.applyConfirmReject"),
			acceptButtonProps: {severity: "warn"},
			rejectButtonProps: {severity: "secondary", outlined: true},
			accept: () => this.apply(),
		});
	}

	private apply(): void {
		this.applying.set(true);
		this.pageError.set(null);
		this.api.applyUpdates().subscribe({
			next: (result) => {
				this.lastApply.set(result);
				this.lastCheck.set(result.before);
				this.applying.set(false);
				this.refreshStatusSilently();
				const summary = result.ok
					? (result.updated ? "updates.applySuccess" : "updates.applyNoUpdates")
					: "updates.applyFailedToast";
				this.messages.add({
					severity: result.ok ? (result.updated ? "success" : "info") : "warn",
					summary: this.translate.translate(summary),
					detail: result.message,
				});
			},
			error: (error: unknown) => {
				this.applying.set(false);
				const detail = this.describeError(error);
				this.pageError.set(detail);
				this.messages.add({
					severity: "error",
					summary: this.translate.translate("updates.applyFailed"),
					detail,
				});
			},
		});
	}

	private refreshStatusSilently(): void {
		this.api.getUpdateStatus().subscribe({
			next: (status) => this.status.set(status),
			error: () => undefined,
		});
	}

	private describeError(error: unknown): string {
		const appError = toAppApiError(error);
		const key = errorCodeTranslationKey(appError.code);
		const translated = this.translate.translate(key);
		const codeText = translated === key ? this.translate.translate("errorCodes.UNKNOWN") : translated;
		return `${codeText} (${appError.code})`;
	}
}
