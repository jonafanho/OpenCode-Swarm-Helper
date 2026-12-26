import {DatePipe, JsonPipe} from "@angular/common";
import {Component, computed, inject, OnInit, signal} from "@angular/core";
import {FormsModule} from "@angular/forms";
import {Router} from "@angular/router";
import type {GenerateConfigResponse, ModelCatalogResponse, ModelOption} from "@opencode-swarm-helper/shared";
import {FREE_MODEL_SELECTION, selectModelsForBudget} from "@opencode-swarm-helper/shared";
import {TranslocoPipe, TranslocoService} from "@jsverse/transloco";
import {MessageService} from "@openng/optimus-ui/api";
import {Button} from "@openng/optimus-ui/button";
import {Card} from "@openng/optimus-ui/card";
import {Checkbox} from "@openng/optimus-ui/checkbox";
import {Message} from "@openng/optimus-ui/message";
import {RadioButton} from "@openng/optimus-ui/radiobutton";
import {TableModule} from "@openng/optimus-ui/table";
import {Tag} from "@openng/optimus-ui/tag";
import {ApiService} from "../../core/api/api.service";
import {errorCodeTranslationKey, toAppApiError} from "../../core/api/api-error";
import {DraftConfigService} from "../../core/state/draft-config.service";

@Component({
	selector: "app-generate-page",
	imports: [DatePipe, JsonPipe, FormsModule, TranslocoPipe, Button, Card, Checkbox, Message, RadioButton, TableModule, Tag],
	templateUrl: "./generate-page.component.html",
})
export class GeneratePageComponent implements OnInit {
	private readonly api = inject(ApiService);
	private readonly translate = inject(TranslocoService);
	private readonly messages = inject(MessageService);
	private readonly router = inject(Router);
	private readonly draft = inject(DraftConfigService);

	readonly freeSelectionValue = FREE_MODEL_SELECTION;
	readonly loadingCatalog = signal(false);
	readonly generating = signal(false);
	readonly catalog = signal<ModelCatalogResponse | null>(null);
	readonly selectedModel = signal<string | null>(null);
	readonly includeOpencodeGoFree = signal(false);
	readonly includeOpencodeFree = signal(false);
	readonly result = signal<GenerateConfigResponse | null>(null);
	readonly pageError = signal<string | null>(null);

	readonly paidModels = computed(() => this.catalog()?.paid ?? []);
	readonly freeGroups = computed(() => this.catalog()?.free ?? {opencodeGo: [], opencode: [], other: []});
	readonly selectedPaidModel = computed(() => this.paidModels().find((model) => model.ref === this.selectedModel()) ?? null);
	readonly isFreeOnly = computed(() => this.selectedModel() === FREE_MODEL_SELECTION);

	readonly budgetModels = computed(() => {
		const catalog = this.catalog();
		const selectedModel = this.selectedModel();
		if (!catalog || !selectedModel) {
			return [] as ModelOption[];
		}
		return selectModelsForBudget(catalog, {
			selectedModel,
			includeOpencodeGoFree: this.includeOpencodeGoFree(),
			includeOpencodeFree: this.includeOpencodeFree(),
		});
	});

	readonly budgetPaidCount = computed(() => this.budgetModels().filter((model) => !model.isFree).length);
	readonly budgetFreeCount = computed(() => this.budgetModels().filter((model) => model.isFree).length);
	readonly canGenerate = computed(() => !this.loadingCatalog() && !this.generating() && this.budgetModels().length > 0);

	ngOnInit(): void {
		this.loadCatalog(false);
	}

	loadCatalog(refresh: boolean): void {
		this.loadingCatalog.set(true);
		this.pageError.set(null);
		this.api.getModels(refresh).subscribe({
			next: (catalog) => {
				this.catalog.set(catalog);
				const current = this.selectedModel();
				if (current && current !== FREE_MODEL_SELECTION && !catalog.paid.some((model) => model.ref === current)) {
					this.selectedModel.set(null);
				}
				this.loadingCatalog.set(false);
			},
			error: (error: unknown) => {
				this.loadingCatalog.set(false);
				this.pageError.set(this.describeError(error));
				this.messages.add({
					severity: "error",
					summary: this.translate.translate("generate.catalogLoadFailed"),
					detail: this.describeError(error),
				});
			},
		});
	}

	selectModel(ref: string): void {
		this.selectedModel.set(ref);
	}

	generate(): void {
		const selectedModel = this.selectedModel();
		if (!selectedModel || this.budgetModels().length === 0) {
			this.messages.add({
				severity: "warn",
				summary: this.translate.translate("generate.needSelection"),
				detail: this.translate.translate("generate.selectionEmpty"),
			});
			return;
		}

		this.generating.set(true);
		this.pageError.set(null);
		this.api.generateConfig({
			selectedModel,
			includeOpencodeGoFree: this.includeOpencodeGoFree(),
			includeOpencodeFree: this.includeOpencodeFree(),
		}).subscribe({
			next: (result) => {
				this.result.set(result);
				this.generating.set(false);
				this.messages.add({
					severity: result.validation.valid ? "success" : "warn",
					summary: this.translate.translate(result.validation.valid ? "generate.resultValid" : "generate.resultInvalid"),
					detail: result.generatorModel.ref,
				});
			},
			error: (error: unknown) => {
				this.generating.set(false);
				const detail = this.describeError(error);
				this.pageError.set(detail);
				this.messages.add({
					severity: "error",
					summary: this.translate.translate("generate.generationFailed"),
					detail,
				});
			},
		});
	}

	loadIntoEditor(): void {
		const result = this.result();
		if (!result) {
			return;
		}
		this.draft.set(result.content);
		void this.router.navigateByUrl("/config");
	}

	saveToConfig(): void {
		const result = this.result();
		if (!result) {
			return;
		}
		this.generating.set(true);
		this.api.saveConfig(result.content).subscribe({
			next: (saved) => {
				this.generating.set(false);
				this.messages.add({
					severity: saved.restart.ok ? "success" : "warn",
					summary: this.translate.translate(saved.restart.ok ? "config.saveSuccess" : "config.saveRestartFailed"),
					detail: saved.snapshot ? this.translate.translate("config.saveSuccessSnapshot", {name: saved.snapshot.name}) : this.translate.translate("config.saveSuccessNoSnapshot"),
				});
			},
			error: (error: unknown) => {
				this.generating.set(false);
				const detail = this.describeError(error);
				this.pageError.set(detail);
				this.messages.add({severity: "error", summary: this.translate.translate("config.saveFailed"), detail});
			},
		});
	}

	async copyJson(): Promise<void> {
		const result = this.result();
		if (!result) {
			return;
		}
		try {
			await navigator.clipboard.writeText(result.content);
			this.messages.add({severity: "success", summary: this.translate.translate("common.copied"), detail: ""});
		} catch {
			this.messages.add({severity: "warn", summary: this.translate.translate("common.copyFailed"), detail: ""});
		}
	}

	formatUsd(value: number | null): string {
		if (value === null || !Number.isFinite(value)) {
			return this.translate.translate("common.notAvailable");
		}
		return this.translate.translate("generate.priceUsd", {amount: this.formatNumber(value, 4)});
	}

	formatScore(value: number): string {
		if (!Number.isFinite(value) || value <= 0) {
			return this.translate.translate("common.notAvailable");
		}
		return this.formatNumber(value, 2);
	}

	formatContext(tokens: number): string {
		if (!Number.isFinite(tokens) || tokens <= 0) {
			return this.translate.translate("common.notAvailable");
		}
		return this.translate.translate("generate.contextTokens", {tokens: new Intl.NumberFormat("en-US").format(tokens)});
	}

	private formatNumber(value: number, maxFractionDigits: number): string {
		return new Intl.NumberFormat("en-US", {minimumFractionDigits: 2, maximumFractionDigits: maxFractionDigits}).format(value);
	}

	private describeError(error: unknown): string {
		const appError = toAppApiError(error);
		const key = errorCodeTranslationKey(appError.code);
		const translated = this.translate.translate(key);
		const codeText = translated === key ? this.translate.translate("errorCodes.UNKNOWN") : translated;
		return `${codeText} (${appError.code})`;
	}
}
