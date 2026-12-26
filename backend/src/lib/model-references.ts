export interface ModelReference {
	path: string;
	value: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function joinPath(base: string, key: string): string {
	if (base === "") {
		return key;
	}
	return /^[A-Za-z_$][\w$-]*$/.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`;
}

/**
 * Extract every model reference that opencode-swarm resolves through OpenCode
 * (agent models, fallbacks, council members, critic/validation/spec models).
 * Non-OpenCode model fields such as memory embeddings and pricing keys are
 * intentionally excluded.
 */
export function extractModelReferences(config: unknown): ModelReference[] {
	const refs: ModelReference[] = [];
	if (!isRecord(config)) {
		return refs;
	}

	const pushValue = (value: unknown, path: string): void => {
		if (typeof value === "string") {
			refs.push({path, value});
		}
	};

	const collectAgentMap = (agents: unknown, basePath: string): void => {
		if (!isRecord(agents)) {
			return;
		}
		for (const [name, agent] of Object.entries(agents)) {
			if (!isRecord(agent)) {
				continue;
			}
			const agentPath = joinPath(basePath, name);
			pushValue(agent.model, joinPath(agentPath, "model"));
			if (Array.isArray(agent.fallback_models)) {
				agent.fallback_models.forEach((fallback, index) => {
					pushValue(fallback, `${joinPath(agentPath, "fallback_models")}[${index}]`);
				});
			}
		}
	};

	const collectSingleAgent = (container: unknown, basePath: string): void => {
		if (!isRecord(container)) {
			return;
		}
		pushValue(container.model, joinPath(basePath, "model"));
		if (Array.isArray(container.fallback_models)) {
			container.fallback_models.forEach((fallback, index) => {
				pushValue(fallback, `${joinPath(basePath, "fallback_models")}[${index}]`);
			});
		}
	};

	collectAgentMap(config.agents, "agents");
	collectSingleAgent(config.skill_improver, "skill_improver");
	collectSingleAgent(config.spec_writer, "spec_writer");

	if (isRecord(config.swarms)) {
		for (const [swarmId, swarm] of Object.entries(config.swarms)) {
			if (!isRecord(swarm)) {
				continue;
			}
			collectAgentMap(swarm.agents, joinPath(joinPath("swarms", swarmId), "agents"));
		}
	}

	if (isRecord(config.council) && isRecord(config.council.general)) {
		const general = config.council.general;
		if (Array.isArray(general.members)) {
			general.members.forEach((member, index) => {
				if (isRecord(member)) {
					pushValue(member.model, `council.general.members[${index}].model`);
				}
			});
		}
		if (isRecord(general.presets)) {
			for (const [presetName, members] of Object.entries(general.presets)) {
				if (!Array.isArray(members)) {
					continue;
				}
				members.forEach((member, index) => {
					if (isRecord(member)) {
						pushValue(member.model, `council.general.presets[${JSON.stringify(presetName)}][${index}].model`);
					}
				});
			}
		}
		pushValue(general.moderatorModel, "council.general.moderatorModel");
	}

	if (isRecord(config.full_auto)) {
		pushValue(config.full_auto.critic_model, "full_auto.critic_model");
	}

	if (isRecord(config.auto_review)) {
		pushValue(config.auto_review.validation_model, "auto_review.validation_model");
		if (isRecord(config.auto_review.final_review)) {
			pushValue(config.auto_review.final_review.model, "auto_review.final_review.model");
		}
	}

	if (isRecord(config.architectural_supervision)) {
		pushValue(config.architectural_supervision.summary_model, "architectural_supervision.summary_model");
	}

	return refs;
}
