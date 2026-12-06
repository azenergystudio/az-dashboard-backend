import { BadRequestException, Injectable, Logger } from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { AlertsService } from '../analytics/alerts.service';
import { EnergyService } from '../analytics/energy.service';
import { ALL_READINGS } from '../readings/reading-tables';
import {
  Diagnosis,
  DiagnosisScope,
  DiagnosisService,
} from './diagnosis.service';
import { ChatMessage, LlmClient, ToolDefinition } from './llm.client';
import { OptimizationService } from './optimization.service';
import { ChatDto } from './dto/ai.dto';

// Lower both on slow (CPU-only) machines: fewer and shorter model calls.
const maxToolRounds = () => Number(process.env.AI_MAX_TOOL_ROUNDS) || 6;
const maxToolResultChars = () =>
  Number(process.env.AI_MAX_TOOL_RESULT_CHARS) || 12000;

const SYSTEM_PROMPT = `You are an experienced energy and HVAC engineer at AZ Energy Studio. You advise the facilities team of ONE building, like a consultant: clear, practical and friendly.

How to work:
- Get every figure from the tools. Never invent values, equipment, dates or savings.
- When the user asks how to optimise, save, reduce, improve or "optimise the data / energy / voltage / devices", they mean the building's REAL equipment and energy use, not this dashboard. First call get_energy_optimization; then, if useful, look closer at the top item.
- Turn the findings into concrete actions on the real equipment: schedules, setpoints, controls, sequences, maintenance, electrical supply. Use the "howToFix" measures plus your own engineering knowledge.
- Say whether figures are live (measured) or predicted (design model), and for which period.
- If something is not measured (for example voltage or power factor), say which meter or BMS point would be needed.
- You are read-only: tell the user what to change; you cannot change settings yourself.

How to write:
- Never mention tool or function names, ids, JSON or field names. Refer to equipment by its tag and name.
- Use Markdown. Start with one or two sentences of overview. Then a numbered list of actions, most valuable first. For each action: **a bold title**, which equipment, why (the figure), how to do it, and the estimated saving when known.
- Finish with one line separating quick wins (no cost) from longer-term work, and note that savings are estimates.
- Keep it concise. Answer in the user's language.`;

const DIAGNOSIS_PROMPT = `You are an HVAC and energy engineer. Explain the diagnosis below to a facilities manager.
Write: one sentence on overall condition; then the most important issues (max 5) in priority order, each with the likely cause and the first thing to check; then one line on data gaps if any.
Use only the facts in the diagnosis JSON. Do not invent readings. Plain text, short paragraphs or "- " bullets, no tables.`;

/** Read-only tools the model may call. Each runs inside the user's building after a tenancy check. */
const TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'get_energy_optimization',
      description:
        'Energy-optimisation analysis of the building, computed from the stored data: biggest consumers, night / weekend and always-on loads, base load, peak demand, measured vs design energy, efficiency (COP) and voltage / power factor when measured, with estimated savings and engineering measures. Call this FIRST for any question about optimising, saving or reducing energy, cost, demand or voltage.',
      parameters: {
        type: 'object',
        properties: {
          days: {
            type: 'number',
            description:
              'Number of days to analyse, ending at the latest data (default 30).',
          },
          from: {
            type: 'string',
            description: 'ISO start date (optional, instead of days).',
          },
          to: {
            type: 'string',
            description: 'ISO end date, exclusive (optional).',
          },
          dataKind: {
            type: 'string',
            enum: ['live', 'predicted'],
            description:
              'Default: live when the building has live data, otherwise predicted.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_assets',
      description:
        'List devices and equipment in the building with tag, name, type, floor and room. Use to find the id of an item the user mentions.',
      parameters: {
        type: 'object',
        properties: {
          search: {
            type: 'string',
            description: 'Part of a tag, name, type or room (optional).',
          },
          kind: { type: 'string', enum: ['device', 'equipment', 'any'] },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_parameters',
      description:
        'Parameters (points) of one device or equipment, with latest live and predicted values.',
      parameters: {
        type: 'object',
        properties: { entityId: { type: 'string' } },
        required: ['entityId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_statistics',
      description:
        'Min / max / average / count of readings for one item over a period, per parameter, separately for live and predicted data. Also returns energy in kWh for kW parameters (hourly average × hours).',
      parameters: {
        type: 'object',
        properties: {
          entityId: { type: 'string' },
          from: { type: 'string', description: 'ISO date, e.g. 2026-01-01' },
          to: {
            type: 'string',
            description: 'ISO date (exclusive end), e.g. 2027-01-01',
          },
          parameter: {
            type: 'string',
            description: 'Part of the parameter name (optional).',
          },
        },
        required: ['entityId', 'from', 'to'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_building_energy',
      description:
        'Building energy summary from the energy model: totals, baseline vs proposed, end-use breakdown, peak demand, and live status.',
      parameters: {
        type: 'object',
        properties: {
          period: {
            type: 'string',
            enum: [
              'today',
              'daily',
              'weekly',
              'monthly',
              'yearly',
              'cumulative',
            ],
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_alerts',
      description:
        'Current alerts for the building (live vs predicted deviations, data quality, missing live data).',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_diagnosis',
      description:
        'Run the rule-based diagnosis for the whole building or one device / equipment item.',
      parameters: {
        type: 'object',
        properties: {
          scope: { type: 'string', enum: ['building', 'device', 'equipment'] },
          entityId: {
            type: 'string',
            description: 'Required for device / equipment.',
          },
        },
        required: ['scope'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_data_range',
      description:
        'First and last timestamps of live and predicted data stored for the building.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

/** Small models sometimes name the tools; replace them with plain words. */
const TOOL_WORDS: Record<string, string> = {
  get_energy_optimization: 'the energy analysis',
  list_assets: 'the equipment list',
  get_parameters: 'the equipment readings',
  get_statistics: 'the statistics',
  get_building_energy: 'the building energy summary',
  get_alerts: 'the alerts',
  run_diagnosis: 'a diagnosis',
  get_data_range: 'the data range',
};
function humanize(text: string) {
  return text.replace(
    /`?\b(get_energy_optimization|list_assets|get_parameters|get_statistics|get_building_energy|get_alerts|run_diagnosis|get_data_range)\b(\(\))?`?/g,
    (_match, name: string) => TOOL_WORDS[name] ?? name,
  );
}

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
    private readonly llm: LlmClient,
    private readonly diagnosis: DiagnosisService,
    private readonly energy: EnergyService,
    private readonly alerts: AlertsService,
    private readonly optimization: OptimizationService,
  ) {}

  status() {
    return this.llm.status();
  }

  async diagnose(
    user: AuthenticatedUser,
    input: {
      scope: DiagnosisScope;
      buildingId?: string;
      entityId?: string;
      explain?: boolean;
    },
  ): Promise<Diagnosis> {
    const result = await this.diagnosis.run(
      user,
      input.scope,
      input.buildingId,
      input.entityId,
    );
    if (input.explain !== false && this.llm.enabled) {
      try {
        const compact = {
          target: result.target,
          healthScore: result.healthScore,
          counts: result.counts,
          findings: result.findings
            .slice(0, 15)
            .map(({ recommendations, id, ...rest }) => ({
              ...rest,
              firstChecks: recommendations.slice(0, 2),
            })),
          insights: result.insights,
        };
        const answer = await this.llm.complete([
          { role: 'system', content: DIAGNOSIS_PROMPT },
          { role: 'user', content: JSON.stringify(compact) },
        ]);
        result.explanation = answer.content;
      } catch (error) {
        this.logger.warn(`Explanation skipped: ${(error as Error).message}`);
        result.explanation = null;
      }
    }
    return result;
  }

  async chat(user: AuthenticatedUser, dto: ChatDto) {
    await this.tenancy.assertBuilding(user, dto.buildingId);
    const status = this.llm.status();
    if (!status.enabled) {
      return {
        configured: false,
        answer: status.reason,
        toolsUsed: [] as string[],
      };
    }

    const building = await this.prisma.building.findUnique({
      where: { id: dto.buildingId },
      select: { name: true, timezone: true },
    });
    let context = `Building: ${building?.name ?? dto.buildingId} (timezone ${building?.timezone ?? 'unknown'}). Today is ${new Date().toISOString().slice(0, 10)}.`;
    if (dto.entityId) {
      const item = await this.describeEntity(
        user,
        dto.buildingId,
        dto.entityId,
      );
      if (item)
        context += ` The user is looking at ${item.entity_type.toLowerCase()} ${item.tag ?? item.name} (id ${item.id}).`;
    }

    const messages: ChatMessage[] = [
      { role: 'system', content: `${SYSTEM_PROMPT}\n${context}` },
      ...dto.messages
        .slice(-12)
        .map((m) => ({ role: m.role, content: m.content }) as ChatMessage),
    ];
    const toolsUsed: string[] = [];

    for (let round = 0; round <= maxToolRounds(); round += 1) {
      const reply = await this.llm.complete(
        messages,
        round < maxToolRounds() ? TOOLS : undefined,
      );
      if (!reply.toolCalls.length) {
        return {
          configured: true,
          answer: humanize(reply.content ?? ''),
          toolsUsed,
        };
      }
      messages.push({
        role: 'assistant',
        content: reply.content ?? null,
        tool_calls: reply.toolCalls,
      });
      for (const call of reply.toolCalls) {
        toolsUsed.push(call.function.name);
        let output: unknown;
        try {
          const args = call.function.arguments
            ? JSON.parse(call.function.arguments)
            : {};
          output = await this.runTool(
            user,
            dto.buildingId,
            call.function.name,
            args,
          );
        } catch (error) {
          output = { error: (error as Error).message };
        }
        let text = JSON.stringify(output);
        if (text.length > maxToolResultChars())
          text = `${text.slice(0, maxToolResultChars())}… (truncated)`;
        messages.push({ role: 'tool', tool_call_id: call.id, content: text });
      }
    }
    return {
      configured: true,
      answer:
        'I could not finish this question within the allowed number of data lookups. Try a narrower question.',
      toolsUsed,
    };
  }

  // ---------------------------------------------------------------- tools

  private async runTool(
    user: AuthenticatedUser,
    buildingId: string,
    name: string,
    args: Record<string, any>,
  ) {
    switch (name) {
      case 'get_energy_optimization':
        return this.optimization.analyze(buildingId, {
          days: args.days ? Number(args.days) : undefined,
          from: args.from ? String(args.from) : undefined,
          to: args.to ? String(args.to) : undefined,
          dataKind: args.dataKind ? String(args.dataKind) : undefined,
        });
      case 'list_assets':
        return this.listAssets(
          buildingId,
          String(args.search ?? ''),
          String(args.kind ?? 'any'),
        );
      case 'get_parameters':
        return this.parameters(user, buildingId, String(args.entityId));
      case 'get_statistics':
        return this.statistics(
          user,
          buildingId,
          String(args.entityId),
          String(args.from),
          String(args.to),
          args.parameter ? String(args.parameter) : undefined,
        );
      case 'get_building_energy': {
        const summary: any = await this.energy.summary(
          user,
          buildingId,
          args.period,
        );
        // The series is long; the model only needs totals and breakdowns.
        const { series, weather, building, ...rest } = summary ?? {};
        return {
          ...rest,
          building: building
            ? {
                name: building.name,
                floorArea: building.grossFloorArea ?? null,
              }
            : null,
          seriesPoints: Array.isArray(series) ? series.length : 0,
        };
      }
      case 'get_alerts': {
        const result: any = await this.alerts.list(user, buildingId, {
          limit: 50,
        });
        return result;
      }
      case 'run_diagnosis': {
        const scope = (
          ['building', 'device', 'equipment'].includes(args.scope)
            ? args.scope
            : 'building'
        ) as DiagnosisScope;
        const result = await this.diagnosis.run(
          user,
          scope,
          buildingId,
          args.entityId,
        );
        return {
          ...result,
          findings: result.findings
            .slice(0, 30)
            .map(({ recommendations, ...rest }) => ({
              ...rest,
              firstCheck: recommendations[0],
            })),
        };
      }
      case 'get_data_range':
        return this.dataRange(buildingId);
      default:
        throw new BadRequestException(`Unknown tool ${name}`);
    }
  }

  private async describeEntity(
    user: AuthenticatedUser,
    buildingId: string,
    entityId: string,
  ) {
    const rows = await this.listAssets(buildingId, '', 'any', entityId);
    return rows[0] ?? null;
  }

  private async listAssets(
    buildingId: string,
    search: string,
    kind: string,
    id?: string,
  ) {
    const like = `%${search.trim()}%`;
    const filter = Prisma.sql`AND (${search.trim() === ''} OR x."tag" ILIKE ${like} OR x."name" ILIKE ${like} OR x.type_name ILIKE ${like} OR x.room ILIKE ${like})`;
    const idFilter = id ? Prisma.sql`AND x."id" = ${id}` : Prisma.empty;
    const kindFilter =
      kind === 'device'
        ? Prisma.sql`AND x.entity_type = 'DEVICE'`
        : kind === 'equipment'
          ? Prisma.sql`AND x.entity_type = 'EQUIPMENT'`
          : Prisma.empty;
    return this.prisma.$queryRaw<
      {
        entity_type: string;
        id: string;
        tag: string | null;
        name: string | null;
        type_name: string | null;
        room: string | null;
        floor: string | null;
      }[]
    >`
      SELECT * FROM (
        SELECT 'DEVICE' AS entity_type, d."id", d."tag", d."name", dt."name" AS type_name, r."name" AS room, f."name" AS floor
        FROM "Device" d JOIN "Room" r ON r."id" = d."roomId" JOIN "Floor" f ON f."id" = r."floorId"
        LEFT JOIN "DeviceType" dt ON dt."id" = d."deviceTypeId"
        WHERE f."buildingId" = ${buildingId}
        UNION ALL
        SELECT 'EQUIPMENT', e."id", e."tag", e."name", et."name", r."name", f."name"
        FROM "Equipment" e JOIN "Room" r ON r."id" = e."roomId" JOIN "Floor" f ON f."id" = r."floorId"
        LEFT JOIN "EquipmentType" et ON et."id" = e."equipmentTypeId"
        WHERE f."buildingId" = ${buildingId}
      ) x WHERE true ${filter} ${idFilter} ${kindFilter}
      ORDER BY x."tag" NULLS LAST LIMIT 60`;
  }

  /** The item must exist in this building (and therefore in the user's organization). */
  private async entityInBuilding(
    user: AuthenticatedUser,
    buildingId: string,
    entityId: string,
  ) {
    const rows = await this.listAssets(buildingId, '', 'any', entityId);
    if (!rows.length)
      throw new BadRequestException(
        'That item is not in this building. Use list_assets to find its id.',
      );
    const item = rows[0];
    if (item.entity_type === 'DEVICE')
      await this.tenancy.assertDevice(user, entityId);
    else await this.tenancy.assertEquipment(user, entityId);
    return item;
  }

  private async parameters(
    user: AuthenticatedUser,
    buildingId: string,
    entityId: string,
  ) {
    const item = await this.entityInBuilding(user, buildingId, entityId);
    const rows = await this.prisma.$queryRaw<
      {
        name: string;
        unit: string | null;
        kind: string;
        value: number;
        recorded_at: Date;
        end_use: string | null;
      }[]
    >`
      SELECT p."name", p."unit", l."kind", l."value"::float AS value, l."recordedAt" AS recorded_at,
             (SELECT eu."name" FROM "AssetParameter" a LEFT JOIN "EnergyEndUse" eu ON eu."id" = a."endUseId"
               WHERE a."parameterId" = l."parameterId" AND COALESCE(a."deviceId", a."equipmentId") = l."entityId" LIMIT 1) AS end_use
      FROM "LatestValue" l JOIN "Parameter" p ON p."id" = l."parameterId"
      WHERE l."buildingId" = ${buildingId} AND l."entityId" = ${entityId}
      ORDER BY p."name", l."kind"`;
    return { item, parameters: rows };
  }

  private async statistics(
    user: AuthenticatedUser,
    buildingId: string,
    entityId: string,
    fromInput: string,
    toInput: string,
    parameter?: string,
  ) {
    const item = await this.entityInBuilding(user, buildingId, entityId);
    const from = new Date(fromInput);
    const to = new Date(toInput);
    if (
      Number.isNaN(from.getTime()) ||
      Number.isNaN(to.getTime()) ||
      from >= to
    )
      throw new BadRequestException(
        'from / to must be valid dates with from before to.',
      );
    const parameterFilter = parameter
      ? Prisma.sql`AND p."name" ILIKE ${`%${parameter}%`}`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      {
        parameter: string;
        unit: string | null;
        kind: string;
        count: number;
        min: number;
        max: number;
        avg: number;
        first: Date;
        last: Date;
        kwh: number | null;
      }[]
    >`
      WITH hourly AS (
        SELECT t."parameterId", LOWER(t."kind") AS kind,
               date_trunc('hour', t."recordedAt") AS hour, AVG(t."value") AS v, COUNT(*) AS n, MIN(t."value") AS mn, MAX(t."value") AS mx,
               MIN(t."recordedAt") AS first, MAX(t."recordedAt") AS last
        FROM ${ALL_READINGS} t
        WHERE t."entityId" = ${entityId} AND t."recordedAt" >= ${from} AND t."recordedAt" < ${to}
        GROUP BY 1, 2, 3
      )
      SELECT p."name" AS parameter, p."unit", h.kind, SUM(h.n)::int AS count, MIN(h.mn)::float AS min, MAX(h.mx)::float AS max,
             (SUM(h.v * h.n) / NULLIF(SUM(h.n), 0))::float AS avg, MIN(h.first) AS first, MAX(h.last) AS last,
             CASE WHEN LOWER(p."unit") = 'kw' THEN SUM(h.v)::float ELSE NULL END AS kwh
      FROM hourly h JOIN "Parameter" p ON p."id" = h."parameterId"
      WHERE true ${parameterFilter}
      GROUP BY 1, 2, 3 ORDER BY 1, 3`;
    return {
      item,
      period: { from: from.toISOString(), to: to.toISOString() },
      note: 'kwh = sum of hourly average kW over the hours that have data (missing hours are not filled).',
      parameters: rows,
    };
  }

  private async dataRange(buildingId: string) {
    const rows = await this.prisma.$queryRaw<
      {
        kind: string;
        first: Date | null;
        last: Date | null;
        parameters: number;
      }[]
    >`
      SELECT l."kind", MIN(l."recordedAt") AS first, MAX(l."recordedAt") AS last, COUNT(*)::int AS parameters
      FROM "LatestValue" l WHERE l."buildingId" = ${buildingId} GROUP BY 1`;
    const [first] = await this.prisma.$queryRaw<
      { live_first: Date | null; predicted_first: Date | null }[]
    >`
      SELECT (SELECT MIN(t."recordedAt") FROM "LiveData" t WHERE t."buildingId" = ${buildingId}) AS live_first,
             (SELECT MIN(t."recordedAt") FROM "PredictedData" t WHERE t."buildingId" = ${buildingId}) AS predicted_first`;
    return {
      latestPerKind: rows,
      firstLive: first?.live_first ?? null,
      firstPredicted: first?.predicted_first ?? null,
    };
  }
}
