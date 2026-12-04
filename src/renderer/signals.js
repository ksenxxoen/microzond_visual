// Сигналы карты: текст и степень важности.
export const SIGNAL_TEXT = {
  limit: 'Вне границ',
  high: 'Выше допуска',
  low: 'Ниже допуска',
  run: 'Серия',
  trend: 'Тренд',
};

export const isBad = (signal) => signal === 'limit' || signal === 'high' || signal === 'low';

export const PLAN_TEXT = { base: 'Базовый', pro: 'Pro', enterprise: 'Enterprise' };
