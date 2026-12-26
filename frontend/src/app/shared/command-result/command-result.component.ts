import {Component, input} from "@angular/core";
import {DatePipe} from "@angular/common";
import type {CommandResult} from "@opencode-swarm-helper/shared";
import {TranslocoPipe} from "@jsverse/transloco";
import {Tag} from "@openng/optimus-ui/tag";

@Component({
	selector: "app-command-result",
	imports: [DatePipe, TranslocoPipe, Tag],
	templateUrl: "./command-result.component.html",
})
export class CommandResultComponent {
	readonly result = input.required<CommandResult>();
	readonly label = input<string | null>(null);
}
