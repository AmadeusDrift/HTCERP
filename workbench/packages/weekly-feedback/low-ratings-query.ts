export function lowRatingsQuery(start: string, end: string) {
  return `query {
    analytics_sellerAnalytics_2025_03_31 {
      sellerAnalyticsView(startDate: "${start}", endDate: "${end}", aggregateBy: DAY, marketplaceId: ["ATVPDKIKX0DER"]) {
        startDate endDate
        totals { reviews { lowRatingReviewCount { value } totalReviewCount { value } } }
        metrics { groupByKey { asin } metrics { reviews { lowRatingReviewCount { value } totalReviewCount { value } } } }
      }
    }
  }`
}
