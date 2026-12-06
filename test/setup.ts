import { Logger } from '@nestjs/common';

// Consumer logs are just noise in tests; comment this out while debugging.
Logger.overrideLogger(false);
