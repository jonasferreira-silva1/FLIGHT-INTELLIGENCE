"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ALLOWED_WS_ROOM_PATTERN = void 0;
exports.getAllowedOrigins = getAllowedOrigins;
exports.isOriginAllowed = isOriginAllowed;
exports.buildHttpCorsOptions = buildHttpCorsOptions;
exports.buildSocketCorsOptions = buildSocketCorsOptions;
exports.isValidRoomName = isValidRoomName;
exports.configureAppSecurity = configureAppSecurity;
const common_1 = require("@nestjs/common");
const helmet_1 = require("helmet");
exports.ALLOWED_WS_ROOM_PATTERN = /^(rec:live|flight:[A-Za-z0-9_-]{2,16})$/;
function getAllowedOrigins() {
    const raw = process.env.CORS_ORIGINS || process.env.FRONTEND_URL || '';
    const parsed = raw
        .split(',')
        .map((origin) => origin.trim().replace(/\/+$/, ''))
        .filter(Boolean);
    if (parsed.length > 0) {
        return parsed;
    }
    if (process.env.NODE_ENV === 'production') {
        return [];
    }
    return ['http://localhost:3000'];
}
function isOriginAllowed(origin) {
    if (!origin) {
        return true;
    }
    const normalized = origin.trim().replace(/\/+$/, '');
    return getAllowedOrigins().includes(normalized);
}
function buildHttpCorsOptions() {
    return {
        origin: (origin, callback) => {
            callback(null, isOriginAllowed(origin));
        },
        credentials: true,
        methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    };
}
function buildSocketCorsOptions() {
    return {
        origin: (origin, callback) => {
            if (isOriginAllowed(origin)) {
                callback(null, true);
            }
            else {
                callback(new Error('Origem CORS não autorizada no WebSocket.'), false);
            }
        },
        credentials: true,
    };
}
function isValidRoomName(room) {
    return (typeof room === 'string' &&
        room.length > 0 &&
        exports.ALLOWED_WS_ROOM_PATTERN.test(room));
}
function configureAppSecurity(app) {
    app.use((0, helmet_1.default)());
    app.enableCors(buildHttpCorsOptions());
    app.useGlobalPipes(new common_1.ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
    }));
}
//# sourceMappingURL=security.config.js.map