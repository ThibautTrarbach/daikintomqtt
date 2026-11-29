export interface ValidationError {
    field: string;
    message: string;
    value?: any;
}
export declare class ConfigValidationError extends Error {
    errors: ValidationError[];
    constructor(errors: ValidationError[]);
}
export declare function validateConfig(config: any): void;
export declare function validateDaikinConfig(daikin: unknown): ValidationError[];
