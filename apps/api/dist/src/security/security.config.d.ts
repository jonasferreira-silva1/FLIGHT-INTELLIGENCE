import { INestApplication } from '@nestjs/common';
export declare const ALLOWED_WS_ROOM_PATTERN: RegExp;
export declare function getAllowedOrigins(): string[];
export declare function isOriginAllowed(origin?: string): boolean;
export declare function buildHttpCorsOptions(): {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => void;
    credentials: boolean;
    methods: string[];
};
export declare function buildSocketCorsOptions(): {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => void;
    credentials: boolean;
};
export declare function isValidRoomName(room: unknown): room is string;
export declare function configureAppSecurity(app: INestApplication): void;
