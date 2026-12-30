import { Body, Controller, Get, Post, Query } from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import {
  CreateReadingsDto,
  ImportReadingsCsvDto,
} from './dto/create-reading.dto';
import {
  BuildingAvailabilityQueryDto,
  DataRangeQueryDto,
  LatestValuesQueryDto,
  ReadingsQueryDto,
  SeriesQueryDto,
} from './dto/reading-query.dto';
import { ReadingsService } from './readings.service';

/**
 * Device / equipment values. `mode=live` reads the LiveData table,
 * `mode=predicted` the PredictedData table; without it, both.
 */
@Controller('readings')
export class ReadingsController {
  constructor(private readonly readings: ReadingsService) {}

  /** Add readings from an admin workflow. Live sources go to LiveData, the rest to PredictedData. */
  @Post()
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  create(
    @Body() dto: CreateReadingsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.readings.ingest(dto, user as any);
  }

  /** CSV with headers: entityType, deviceId, equipmentId, parameterId, recordedAt, value, quality (predicted data). */
  @Post('import/csv')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  importCsv(
    @Body() dto: ImportReadingsCsvDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.readings.importCsv(dto.buildingId, dto.csv, user as any);
  }

  /** Raw values of one item, oldest or newest first, with paging. */
  @Get()
  @Permissions(PermissionsList.DATA_READ)
  list(
    @Query() query: ReadingsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.readings.history(query, user as any);
  }

  /** Averages per time bucket, for charts. */
  @Get('series')
  @Permissions(PermissionsList.DATA_READ)
  series(
    @Query() query: SeriesQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.readings.series(query, user as any);
  }

  /** First / last date and count per parameter for one item. */
  @Get('range')
  @Permissions(PermissionsList.DATA_READ)
  range(
    @Query() query: DataRangeQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.readings.range(query, user as any);
  }

  /** Every variable connected to one item: Live, Baseline, ECM data and mapped parameters. */
  @Get('variables')
  @Permissions(PermissionsList.DATA_READ)
  variables(
    @Query() query: DataRangeQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.readings.variables(query, user as any);
  }

  /** First / last date and years with data for a whole building. */
  @Get('availability')
  @Permissions(PermissionsList.DATA_READ)
  availability(
    @Query() query: BuildingAvailabilityQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.readings.availability(query, user as any);
  }

  /** Newest value per item + parameter. */
  @Get('latest')
  @Permissions(PermissionsList.DATA_READ)
  latest(
    @Query() query: LatestValuesQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.readings.latest(query, user as any);
  }
}
