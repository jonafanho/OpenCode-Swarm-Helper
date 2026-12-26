import {DatePipe, JsonPipe} from "@angular/common";
import {HttpErrorResponse} from "@angular/common/http";
import {Component, computed, inject, OnInit, signal} from "@angular/core";
import {FormsModule} from "@angular/forms";
import type {ConfigContentResponse, ConfigResetResponse, ConfigSaveResponse, ConfigValidationResult, SnapshotDetail, ValidationIssue} from "@opencode-swarm-helper/shared";
import {TranslocoPipe, TranslocoService} from "@jsverse/transloco";
import {ConfirmationService, MessageService} from "@openng/optimus-ui/api";
import {Button} from "@openng/optimus-ui/button";
import {Card} from "@openng/optimus-ui/card";
import {Dialog} from "@openng/optimus-ui/dialog";
import {Message} from "@openng/optimus-ui/message";
import {TableModule} from "@openng/optimus-ui/table";
import {Tag} from "@openng/optimus-ui/tag";
import {Textarea} from "@openng/optimus-ui/textarea";
import {ApiService} from "../../core/api/api.service";
import {errorCodeTranslationKey, toAppApiError} from "../../core/api/api-error";
import {DraftConfigService} from "../../core/state/draft-config.service";
import {CommandResultComponent} from "../../shared/command-result/command-result.component";

@Component({
	selector: "app-config-page",
	imports: [DatePipe, JsonPipe, FormsModule, TranslocoPipe, Button, Card, Dialog, Message, TableModule, Tag, Textarea, CommandResultComponent],
	templateUrl: "./config-page.component.html",
})
export class ConfigPageComponent implements OnInit {
	private readonly api = inject(ApiService);
	private readonly translate = inject(TranslocoService);
	private readonly messages = inject(MessageService);
	private readonly confirmation = inject(ConfirmationService);
	private readonly draft = inject(DraftConfigService);

	readonly loading = signal(false);
	readonly saving = signal(false);
	readonly validating = signal(false);
	readonly resetting = signal(false);
	readonly snapshotLoading = signal(false);

	readonly config = signal<ConfigContentResponse | null>(null);
	readonly editorContent = signal("");
	readonly validation = signal<ConfigValidationResult | null>(null);
	readonly lastSave = signal<ConfigSaveResponse | null>(null);
	readonly lastReset = signal<ConfigResetResponse | null>(null);
	readonly pageError = signal<string | null>(null);

	readonly snapshotDialogVisible = signal(false);
	readonly selectedSnapshot = signal<SnapshotDetail | null>(null);

	readonly hasConfig = computed(() => this.config()?.exists ?? false);
	readonly snapshots = computed(() => this.config()?.snapshots ?? []);
	readonly validationIssues = computed(() => this.validation()?.errors ?? []);

	ngOnInit(): void {
		const draft = this.draft.consume();
		if (draft !== null) {
			this.editorContent.set(draft);
			this.validation.set(null);
			this.messages.add({
				severity: "info",
				summary: this.translate.translate("config.draftLoaded"),
				detail: "",
			});
		}
		this.load(draft !== null);
	}

	load(preserveEditor = false): void {
		this.loading.set(true);
		this.pageError.set(null);
		this.api.getConfig().subscribe({
			next: (config) => {
				this.config.set(config);
				if (!preserveEditor) {
					this.editorContent.set(config.content ?? "");
					this.validation.set(config.validation);
				}
				this.lastSave.set(null);
				this.lastReset.set(null);
				this.loading.set(false);
			},
			error: (error: unknown) => {
				this.loading.set(false);
				this.pageError.set(this.describeError(error));
			},
		});
	}

	onEditorChange(value: string): void {
		this.editorContent.set(value);
	}

	validate(): void {
		this.validating.set(true);
		this.pageError.set(null);

		const formatted = this.tryFormatJson(this.editorContent());
		const content = formatted ?? this.editorContent();
		if (formatted !== null) {
			this.editorContent.set(formatted);
		}

		this.api.validateConfig(content).subscribe({
			next: (result) => {
				this.validation.set(result);
				this.validating.set(false);
				const detail = result.valid
					? this.translate.translate("config.validatedToast")
					: this.translate.translate("validation.issueCount", {count: result.errors.length});
				this.messages.add({
					severity: result.valid ? "success" : "warn",
					summary: this.translate.translate(result.valid ? "config.validateSuccess" : "config.validateFailed"),
					detail,
				});
			},
			error: (error: unknown) => {
				this.validating.set(false);
				this.showError("config.validateFailedToast", error);
			},
		});
	}

	private tryFormatJson(content: string): string | null {
		try {
			const parsed = JSON.parse(content) as unknown;
			return `${JSON.stringify(parsed, null, 2)}\n`;
		} catch {
			return null;
		}
	}

	save(): void {
		this.saving.set(true);
		this.pageError.set(null);
		this.api.saveConfig(this.editorContent()).subscribe({
			next: (result) => {
				this.saving.set(false);
				this.lastSave.set(result);
				this.lastReset.set(null);
				this.validation.set(result.validation);
				this.editorContent.set(result.content);
				this.config.update((current) => current ? {
					...current,
					exists: true,
					content: result.content,
					modifiedAt: result.modifiedAt,
					validation: result.validation,
					snapshots: result.snapshot ? [result.snapshot, ...current.snapshots.filter((s) => s.name !== result.snapshot?.name)] : current.snapshots,
				} : current);
				const summary = this.translate.translate(result.restart.ok ? "config.saveSuccess" : "config.saveRestartFailed");
				const detail = result.snapshot
					? this.translate.translate("config.saveSuccessSnapshot", {name: result.snapshot.name})
					: this.translate.translate("config.saveSuccessNoSnapshot");
				this.messages.add({severity: result.restart.ok ? "success" : "warn", summary, detail});
				this.load();
			},
			error: (error: unknown) => {
				this.saving.set(false);
				const validation = this.validationFromError(error);
				if (validation) {
					this.validation.set(validation);
				}
				this.showError("config.saveFailed", error);
			},
		});
	}

	confirmReset(): void {
		this.confirmation.confirm({
			header: this.translate.translate("config.resetConfirmHeader"),
			message: this.translate.translate("config.resetConfirmMessage"),
			icon: "pi pi-exclamation-triangle",
			acceptLabel: this.translate.translate("config.resetConfirmAccept"),
			rejectLabel: this.translate.translate("config.resetConfirmReject"),
			acceptButtonProps: {severity: "danger"},
			rejectButtonProps: {severity: "secondary", outlined: true},
			accept: () => this.reset(),
		});
	}

	private reset(): void {
		this.resetting.set(true);
		this.pageError.set(null);
		this.api.resetConfig().subscribe({
			next: (result) => {
				this.resetting.set(false);
				this.lastReset.set(result);
				this.lastSave.set(null);
				this.applyConfigResponse(result.config);
				const summary = this.translate.translate(result.restart.ok ? "config.resetSuccess" : "config.resetRestartFailed");
				const detail = result.snapshot
					? this.translate.translate("config.resetSnapshot", {name: result.snapshot.name})
					: this.translate.translate("config.saveSuccessNoSnapshot");
				this.messages.add({severity: result.restart.ok ? "success" : "warn", summary, detail});
			},
			error: (error: unknown) => {
				this.resetting.set(false);
				this.showError("config.resetFailed", error);
			},
		});
	}

	viewSnapshot(name: string): void {
		this.snapshotLoading.set(true);
		this.api.getSnapshot(name).subscribe({
			next: (snapshot) => {
				this.selectedSnapshot.set(snapshot);
				this.snapshotDialogVisible.set(true);
				this.snapshotLoading.set(false);
			},
			error: (error: unknown) => {
				this.snapshotLoading.set(false);
				this.showError("config.snapshotLoadFailed", error);
			},
		});
	}

	closeSnapshotDialog(): void {
		this.snapshotDialogVisible.set(false);
	}

	issueSeverity(issue: ValidationIssue): "danger" | "warn" | "info" {
		if (issue.source === "json" || issue.source === "schema") {
			return "danger";
		}
		if (issue.source === "model") {
			return "warn";
		}
		return "info";
	}

	private applyConfigResponse(config: ConfigContentResponse): void {
		this.config.set(config);
		this.editorContent.set(config.content ?? "");
		this.validation.set(config.validation);
	}

	private validationFromError(error: unknown): ConfigValidationResult | null {
		if (!(error instanceof HttpErrorResponse)) {
			return null;
		}
		const body = error.error;
		if (
			typeof body === "object" &&
			body !== null &&
			"error" in body &&
			typeof (body as { error?: unknown }).error === "object" &&
			(body as { error?: unknown }).error !== null
		) {
			const details = ((body as { error: { details?: unknown } }).error).details;
			if (
				typeof details === "object" &&
				details !== null &&
				"validation" in details &&
				typeof (details as { validation?: unknown }).validation === "object" &&
				(details as { validation?: unknown }).validation !== null
			) {
				return (details as { validation: ConfigValidationResult }).validation;
			}
		}
		return null;
	}

	private showError(summaryKey: string, error: unknown): void {
		const appError = toAppApiError(error);
		const detail = this.describeAppError(appError);
		this.pageError.set(detail);
		this.messages.add({
			severity: "error",
			summary: this.translate.translate(summaryKey),
			detail,
		});
	}

	private describeError(error: unknown): string {
		return this.describeAppError(toAppApiError(error));
	}

	private describeAppError(error: ReturnType<typeof toAppApiError>): string {
		const key = errorCodeTranslationKey(error.code);
		const translated = this.translate.translate(key);
		const codeText = translated === key ? this.translate.translate("errorCodes.UNKNOWN") : translated;
		return `${codeText} (${error.code})`;
	}
}
