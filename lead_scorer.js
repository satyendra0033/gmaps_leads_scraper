/**
 * Calculates a lead score from 0 to 100 based on marketing opportunity.
 * 
 * Criteria:
 * - No website: +30
 * - Outdated or poorly designed website: +20
 * - Slow website or poor mobile experience: +15
 * - Google rating below 4.0: +15
 * - Fewer than 20 reviews: +10
 * - No social media presence: +5
 * - Weak SEO signals: +5
 * 
 * Max score: 100.
 * 
 * Returns { score: number, reason: string }
 */
export function calculateLeadScore(business) {
  let score = 0;
  const reasons = [];

  // 1. Google Rating below 4.0: +15
  const rating = parseFloat(business.rating);
  if (!isNaN(rating)) {
    if (rating < 4.0) {
      score += 15;
      reasons.push(`Google rating below 4.0 (${rating})`);
    }
  } else {
    score += 15;
    reasons.push("No Google rating");
  }

  // 2. Fewer than 20 reviews: +10
  const reviewCount = parseInt(business.reviewCount);
  if (!isNaN(reviewCount)) {
    if (reviewCount < 20) {
      score += 10;
      reasons.push(`Fewer than 20 reviews (${reviewCount} reviews)`);
    }
  } else {
    score += 10;
    reasons.push("No Google reviews");
  }

  // 3. Website Opportunity
  if (!business.website) {
    score += 30;
    reasons.push("No website");
  } else {
    // Has website
    // Outdated or poorly designed website: +20
    if (business.outdatedWebsite === "yes") {
      score += 20;
      reasons.push("Outdated website");
    }

    // Slow or poor mobile experience: +15
    if (business.mobileResponsive === "no") {
      score += 15;
      reasons.push("Poor mobile experience");
    }

    // No social media presence: +5
    if (business.hasSocialMedia === "no" || !business.socialMedia) {
      score += 5;
      reasons.push("No social media presence");
    }

    // Weak SEO signals: +5
    if (business.weakSEO === "yes") {
      score += 5;
      reasons.push("Weak SEO signals");
    }
  }

  // Cap the final score at 100 and floor at 0
  const finalScore = Math.max(0, Math.min(100, score));
  const reasonStr = reasons.length > 0 ? reasons.join("; ") : "Good digital presence";

  return {
    score: finalScore,
    reason: reasonStr
  };
}
