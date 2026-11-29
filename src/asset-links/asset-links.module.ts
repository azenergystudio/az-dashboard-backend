import { Module } from '@nestjs/common';

import { AssetLinksController } from './asset-links.controller';
import { AssetLinksService } from './asset-links.service';

@Module({
  controllers: [AssetLinksController],
  providers: [AssetLinksService],
  exports: [AssetLinksService],
})
export class AssetLinksModule {}
